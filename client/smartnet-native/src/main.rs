#![cfg_attr(target_os = "windows", windows_subsystem = "console")]
use std::io::{Read, Write};
use tarnveil_smartnet_native::{Processor, HEADER, MAX_PACKET};

fn main() {
    if let Err(error) = serve() {
        eprintln!("SmartNet native stopped: {error}");
        std::process::exit(1);
    }
}

fn serve() -> Result<(), String> {
    let root = std::env::args_os()
        .nth(1)
        .ok_or("Missing native asset directory")?;
    let mut processor = Processor::new(root.into());
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    loop {
        let mut header = [0u8; HEADER];
        match input.read_exact(&mut header) {
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(()),
            Err(_) => return Err("Native pipe read failed".into()),
            Ok(()) => {}
        }
        let size = u32::from_le_bytes(header[8..12].try_into().unwrap()) as usize;
        if size > MAX_PACKET - HEADER {
            return Err("Native pipe packet too large".into());
        }
        let mut packet = Vec::with_capacity(HEADER + size);
        packet.extend(header);
        packet.resize(HEADER + size, 0);
        input
            .read_exact(&mut packet[HEADER..])
            .map_err(|_| "Truncated native pipe packet")?;
        output
            .write_all(&processor.process(&packet))
            .map_err(|_| "Native pipe write failed")?;
        output.flush().map_err(|_| "Native pipe flush failed")?;
    }
}
