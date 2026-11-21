use sonora::config::{EchoCanceller, MaxProcessingRate, TransparentModeType};
use sonora::{AudioProcessing, Config, StreamConfig};
use std::{env, fs, io, time::Instant};

fn read_f32(path: &str) -> io::Result<Vec<f32>> {
    let bytes = fs::read(path)?;
    if bytes.len() % 4 != 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid float PCM size"));
    }
    let samples: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
    if samples.iter().any(|x| !x.is_finite()) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "nonfinite audio"));
    }
    Ok(samples)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().collect();
    if args.len() != 5 {
        return Err("usage: probe render.f32 incoming.f32 output.f32 hmm|legacy".into());
    }
    let reference = read_f32(&args[1])?;
    let incoming = read_f32(&args[2])?;
    if reference.len() != incoming.len() || incoming.len() % 480 != 0 {
        return Err("expected equal 48kHz mono / 10ms blocks".into());
    }
    let transparent_mode = match args[4].as_str() {
        "hmm" => TransparentModeType::Hmm,
        "legacy" => TransparentModeType::Legacy,
        _ => return Err("invalid mode".into()),
    };
    let mut config = Config {
        echo_canceller: Some(EchoCanceller { enforce_high_pass_filtering: false, transparent_mode }),
        ..Default::default()
    };
    config.pipeline.maximum_internal_processing_rate = MaxProcessingRate::Rate48kHz;
    let stream = StreamConfig::new(48000, 1);
    let mut processor = AudioProcessing::builder().config(config).capture_config(stream).render_config(stream).build();
    let mut output = Vec::with_capacity(incoming.len() * 4);
    let mut render_out = [0.0f32; 480];
    let mut capture_out = [0.0f32; 480];
    let start = Instant::now();
    for (r, x) in reference.chunks_exact(480).zip(incoming.chunks_exact(480)) {
        processor.process_render_f32(&[r], &mut [&mut render_out])?;
        processor.process_capture_f32(&[x], &mut [&mut capture_out])?;
        for sample in capture_out {
            if !sample.is_finite() || sample.abs() > 2.0 { return Err("invalid processed audio".into()); }
            output.extend_from_slice(&sample.to_le_bytes());
        }
    }
    fs::write(&args[3], output)?;
    println!("{{\"samples\":{},\"processingMs\":{:.3}}}", incoming.len(), start.elapsed().as_secs_f64() * 1000.0);
    Ok(())
}
