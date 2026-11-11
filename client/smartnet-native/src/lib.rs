//! Frozen SmartNet models, CPU only. Binary requests never select filesystem paths.
use ort::{
    session::{builder::GraphOptimizationLevel, Session},
    value::TensorRef,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{mpsc, OnceLock},
    time::Duration,
};

pub const MAX_PACKET: usize = 16 * 1024;
pub const HEADER: usize = 12;
pub const OPEN: u32 = 1;
pub const RUN: u32 = 2;
pub const RELEASE: u32 = 3;
pub const V54_SHA: &str = "37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce";
pub const V5_SHA: &str = "ddbd499da622d7017316407e7ab9fad310777b0338e7910c70ea3bfaa54b5b44";
pub const CLICKS_SHA: &str = "622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13";
pub const RUNTIME_SHA: &str = "18370c375f07357fa5874344a9d9ac17e6b6fe1eb18b1dd209d79483b4470257";
static RUNTIME: OnceLock<Result<PathBuf, String>> = OnceLock::new();

fn safe_file(root: &Path, name: &str) -> Result<PathBuf, String> {
    let root = root
        .canonicalize()
        .map_err(|_| "Native assets unavailable")?;
    let file = root
        .join(name)
        .canonicalize()
        .map_err(|_| "Native asset unavailable")?;
    if file.parent() != Some(root.as_path()) || !file.is_file() {
        return Err("Native asset outside bundle".into());
    }
    Ok(file)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub session_id: u32,
    pub model_id: &'static str,
    pub model_sha256: &'static str,
    pub hidden_size: usize,
    pub auxiliary_outputs: usize,
    pub provider: &'static str,
    pub input_names: [&'static str; 4],
}

pub struct Engine {
    session: Session,
    info: ModelInfo,
    input: Vec<f32>,
}

fn checked_hash(file: &Path, expected: &str) -> Result<(), String> {
    let bytes = fs::read(file).map_err(|_| "Native asset unreadable")?;
    if format!("{:x}", Sha256::digest(&bytes)) != expected {
        return Err("Native asset checksum mismatch".into());
    }
    Ok(())
}

fn tensor_view(shape: Vec<usize>, data: &[f32]) -> Result<TensorRef<'_, f32>, String> {
    TensorRef::from_array_view((shape, data)).map_err(|e| e.to_string())
}

fn matches_shape(actual: &[i64], expected: &[i64], batch_axis: usize) -> bool {
    actual.len() == expected.len()
        && actual
            .iter()
            .zip(expected)
            .enumerate()
            .all(|(axis, (&a, &b))| a == b || axis == batch_axis && a == -1)
}

impl Engine {
    fn new(root: &Path, id: u32) -> Result<Self, String> {
        let (name, sha, hidden_size, auxiliary_outputs) = match id {
            0 => ("smartnet-v54-psa", V54_SHA, 512, 0),
            1 => ("smartnet-v5-candidate", V5_SHA, 513, 0),
            2 => ("smartnet-v54-clicks-v1", CLICKS_SHA, 512, 3),
            _ => return Err("Unknown native model".into()),
        };
        let library = safe_file(root, "onnxruntime.dll")?;
        let loaded = RUNTIME
            .get_or_init(|| {
                checked_hash(&library, RUNTIME_SHA)?;
                ort::init_from(&library)
                    .map_err(|e| e.to_string())?
                    .with_name("TarnVeil SmartNet")
                    .with_telemetry(false)
                    .commit();
                Ok(library.clone())
            })
            .as_ref()
            .map_err(Clone::clone)?;
        if loaded != &library {
            return Err("Native runtime already initialized elsewhere".into());
        }
        let model = safe_file(root, &format!("{name}.onnx"))?;
        checked_hash(&model, sha)?;
        let session = Session::builder()
            .map_err(|e| e.to_string())?
            .with_intra_threads(1)
            .map_err(|e| e.to_string())?
            .with_inter_threads(1)
            .map_err(|e| e.to_string())?
            .with_parallel_execution(false)
            .map_err(|e| e.to_string())?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| e.to_string())?
            .commit_from_file(model)
            .map_err(|e| e.to_string())?;
        let info = ModelInfo {
            session_id: 0,
            model_id: name,
            model_sha256: sha,
            hidden_size,
            auxiliary_outputs,
            provider: "CPUExecutionProvider",
            input_names: [
                "spectrum",
                "fine_spectrum",
                "hidden",
                "previous_log_magnitude",
            ],
        };
        for (input, shape) in [
            ("spectrum", vec![1, 1, 513, 2]),
            ("fine_spectrum", vec![1, 1, 2, 257, 2]),
            ("hidden", vec![1, 1, hidden_size as i64]),
            ("previous_log_magnitude", vec![1, 513]),
        ] {
            let value = session
                .inputs()
                .iter()
                .find(|v| v.name() == input)
                .ok_or("Native input missing")?;
            let batch_axis = if input == "hidden" { 1 } else { 0 };
            if !value
                .dtype()
                .tensor_shape()
                .is_some_and(|s| matches_shape(s.as_ref(), &shape, batch_axis))
            {
                return Err("Native input shape mismatch".into());
            }
        }
        for output in ["enhanced", "hidden_out", "log_magnitude_out"] {
            if !session.outputs().iter().any(|v| v.name() == output) {
                return Err("Native output missing".into());
            }
        }
        if auxiliary_outputs != 0
            && !session
                .outputs()
                .iter()
                .any(|v| v.name() == "auxiliary_logits")
        {
            return Err("Native auxiliary output missing".into());
        }
        Ok(Self {
            session,
            info,
            input: vec![0.0; 2054 + hidden_size + 513],
        })
    }

    fn run(&mut self, body: &[u8]) -> Result<Vec<u8>, String> {
        if body.len() != self.input.len() * 4 {
            return Err("Native input length mismatch".into());
        }
        for (out, bytes) in self.input.iter_mut().zip(body.chunks_exact(4)) {
            *out = f32::from_le_bytes(bytes.try_into().unwrap());
            if !out.is_finite() {
                return Err("Native input is not finite".into());
            }
        }
        let hidden_size = self.info.hidden_size;
        let h = 2054 + hidden_size;
        let results = self
            .session
            .run(ort::inputs! {
                "spectrum" => tensor_view(vec![1,1,513,2],&self.input[..1026])?,
                "fine_spectrum" => tensor_view(vec![1,1,2,257,2],&self.input[1026..2054])?,
                "hidden" => tensor_view(vec![1,1,hidden_size],&self.input[2054..h])?,
                "previous_log_magnitude" => tensor_view(vec![1,513],&self.input[h..])?
            })
            .map_err(|e| e.to_string())?;
        let mut out =
            Vec::with_capacity(4 * (1028 + hidden_size + 513 + self.info.auxiliary_outputs));
        for (name, size) in [
            ("enhanced", 1028),
            ("hidden_out", hidden_size),
            ("log_magnitude_out", 513),
        ] {
            let (_, data) = results[name]
                .try_extract_tensor::<f32>()
                .map_err(|e| e.to_string())?;
            if data.len() != size || data.iter().any(|x| !x.is_finite()) {
                return Err("Invalid native output".into());
            }
            for x in data {
                out.extend_from_slice(&x.to_le_bytes());
            }
        }
        if self.info.auxiliary_outputs != 0 {
            let (_, data) = results["auxiliary_logits"]
                .try_extract_tensor::<f32>()
                .map_err(|e| e.to_string())?;
            if data.len() != self.info.auxiliary_outputs || data.iter().any(|x| !x.is_finite()) {
                return Err("Invalid native auxiliary output".into());
            }
            for x in data {
                out.extend_from_slice(&x.to_le_bytes());
            }
        }
        Ok(out)
    }
}

pub fn encode_response(id: u32, result: Result<Vec<u8>, String>) -> Vec<u8> {
    let (status, body) = match result {
        Ok(b) => (0u32, b),
        Err(_) => (1u32, b"Native inference unavailable".to_vec()),
    };
    let mut out = Vec::with_capacity(HEADER + body.len());
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&status.to_le_bytes());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend(body);
    out
}

pub fn decode_request(packet: &[u8]) -> Result<(u32, u32, &[u8]), String> {
    if packet.len() < HEADER || packet.len() > MAX_PACKET {
        return Err("Invalid native packet size".into());
    }
    let u = |n| u32::from_le_bytes(packet[n..n + 4].try_into().unwrap());
    if u(0) == 0 || u(8) as usize != packet.len() - HEADER {
        return Err("Invalid native packet header".into());
    }
    Ok((u(0), u(4), &packet[HEADER..]))
}

pub struct Processor {
    root: PathBuf,
    engines: HashMap<u32, Engine>,
}
impl Processor {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            engines: HashMap::new(),
        }
    }
    pub fn process(&mut self, packet: &[u8]) -> Vec<u8> {
        let request = decode_request(packet);
        let id = request.as_ref().map(|r| r.0).unwrap_or(0);
        encode_response(
            id,
            request.and_then(|(_, op, body)| match op {
                OPEN if body.len() == 4
                    && self.engines.len() < 2
                    && !self.engines.contains_key(&id) =>
                {
                    let mut engine =
                        Engine::new(&self.root, u32::from_le_bytes(body.try_into().unwrap()))?;
                    engine.info.session_id = id;
                    let info = serde_json::to_vec(&engine.info)
                        .map_err(|_| "Native metadata unavailable")?;
                    self.engines.insert(id, engine);
                    Ok(info)
                }
                RUN if body.len() >= 4 => self
                    .engines
                    .get_mut(&u32::from_le_bytes(body[..4].try_into().unwrap()))
                    .ok_or("Native session closed".into())
                    .and_then(|e| e.run(&body[4..])),
                RELEASE if body.len() == 4 => {
                    self.engines
                        .remove(&u32::from_le_bytes(body.try_into().unwrap()));
                    Ok(Vec::new())
                }
                _ => Err("Invalid native operation".into()),
            }),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dynamic_batch_is_supported_without_allowing_dynamic_state_width() {
        assert!(matches_shape(&[1, -1, 512], &[1, 1, 512], 1));
        assert!(matches_shape(&[-1, 1, 2, 257, 2], &[1, 1, 2, 257, 2], 0));
        assert!(!matches_shape(&[1, 1, -1], &[1, 1, 512], 1));
        assert!(!matches_shape(&[1, -1, 513], &[1, 1, 512], 1));
        assert!(!matches_shape(&[2, 1, 512], &[1, 1, 512], 1));
    }
    #[test]
    fn malformed_packet_lengths_and_zero_ids_are_rejected() {
        assert!(decode_request(&[0; 12]).is_err());
        let mut packet = vec![0; 16];
        packet[..4].copy_from_slice(&1u32.to_le_bytes());
        assert!(decode_request(&packet).is_err());
        packet[8..12].copy_from_slice(&4u32.to_le_bytes());
        assert!(decode_request(&packet).is_ok());
        packet.resize(MAX_PACKET + 1, 0);
        assert!(decode_request(&packet).is_err());
    }
    #[test]
    fn unknown_session_cannot_infer_and_release_cannot_open_a_model() {
        let mut processor = Processor::new(PathBuf::from("not-a-bundle"));
        for op in [RUN, RELEASE] {
            let mut packet = vec![0; 16];
            packet[..4].copy_from_slice(&1u32.to_le_bytes());
            packet[4..8].copy_from_slice(&op.to_le_bytes());
            packet[8..12].copy_from_slice(&4u32.to_le_bytes());
            let response = processor.process(&packet);
            assert_eq!(
                u32::from_le_bytes(response[4..8].try_into().unwrap()),
                if op == RUN { 1 } else { 0 }
            );
            assert!(processor.engines.is_empty());
        }
    }
}

struct Job {
    packet: Vec<u8>,
    reply: mpsc::Sender<Vec<u8>>,
}
pub struct NativeWorker {
    sender: mpsc::SyncSender<Job>,
}
impl NativeWorker {
    pub fn spawn(root: PathBuf) -> Result<Self, String> {
        let (sender, receiver) = mpsc::sync_channel::<Job>(1);
        std::thread::Builder::new()
            .name("SmartNet CPU".into())
            .spawn(move || {
                let mut processor = Processor::new(root);
                while let Ok(job) = receiver.recv() {
                    let _ = job.reply.send(processor.process(&job.packet));
                }
            })
            .map_err(|_| "Native worker unavailable")?;
        Ok(Self { sender })
    }
    pub fn request(&self, packet: Vec<u8>) -> Result<Vec<u8>, String> {
        decode_request(&packet)?;
        let (reply, receiver) = mpsc::channel();
        self.sender
            .try_send(Job { packet, reply })
            .map_err(|_| "Native worker busy")?;
        receiver
            .recv_timeout(Duration::from_secs(20))
            .map_err(|_| "Native worker unavailable".into())
    }
}
