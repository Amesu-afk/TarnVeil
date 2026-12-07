#!/usr/bin/env python3
"""Freeze and optionally render the final-only SmartNet click-veto holdout.

Plan-only example (does not create WAV files or corpus.json):

    E:/TarnVeil_GTCRN_Training/env/Scripts/python.exe \
      client/scripts/voice-robustness/prepare-final-click-veto-holdout.py \
      output/final-click-veto-holdout-20261129 --plan-only

After the plan has been reviewed, generation requires its exact byte SHA-256:

    E:/TarnVeil_GTCRN_Training/env/Scripts/python.exe \
      client/scripts/voice-robustness/prepare-final-click-veto-holdout.py \
      output/final-click-veto-holdout-20261129 \
      --approve-plan-sha256 <sha256 printed by --plan-only>

The generated schema is intentionally the small contract consumed by
client/scripts/smartnet-transient-veto-corpus.mjs: corpus.json plus aligned
<name>-input.wav and <name>-clean.wav files at 48 kHz. This script never runs a
model, reads final results, changes production code, or changes model weights.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import random
import re
import shutil
import sys
import uuid
from collections import Counter
from pathlib import Path
from typing import Any, Iterable

import numpy as np
import soundfile as sf

from voice_eval_policy import identities
from voice_source_contract import canonical_family, recording_aliases


REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT_PATH = Path(__file__).resolve()
RATE = 48_000
DURATION_SECONDS = 7.0
SCENE_FRAMES = round(DURATION_SECONDS * RATE)
SEED = 20_261_129
SPEAKERS = ("p295", "p300", "p302")
PREFIXES_SECONDS = (0.75, 1.0, 1.25)
SPEECH_LEVELS_DBFS = {"normal": -22.0, "quiet": -42.0}
MOUSE_PEAKS = {"normal": 0.08, "quiet": 0.015}
SPEECH_PEAK_CAP = 0.89
INPUT_PEAK_CAP = 0.98
MIN_SPEECH_SECONDS = 4.0
MAX_SPEECH_SECONDS = 5.5
SPEECH_FILES_PER_SPEAKER = 4
MAX_MANIFEST_BYTES = 64 * 1024 * 1024

DEFAULT_VCTK_ROOT = REPO_ROOT / "smartnet/datasets/curated48/external/vctk48"
DEFAULT_MOUSE_ROOT = (
    REPO_ROOT
    / "smartnet/datasets/curated48/extracted/mouse_click_cc0/wav48/test"
)
MOUSE_MANIFEST = (
    REPO_ROOT
    / "smartnet/datasets/curated48/extracted/mouse_click_cc0/manifest.jsonl"
)
EXTERNAL_TRAINING_ROOT = Path("E:/TarnVeil_GTCRN_Training/smartnet")

MOUSE_SPECS = (
    {
        "filename": "freesound_154759_48k_mono.wav",
        "source_id": "freesound:154759",
        "short_id": "fs154759",
        "sha256": "0e6469ab22dfbc2742a9c9293e0a28d0ec601c4f380c0f10cd9c78d74a36f079",
    },
    {
        "filename": "freesound_208204_48k_mono.wav",
        "source_id": "freesound:208204",
        "short_id": "fs208204",
        "sha256": "dcdc374bbb2bd2325a8fb2300ce96cc899a006d2bb5e702d71eb6f1f30d2e20c",
    },
    {
        "filename": "freesound_210383_48k_mono.wav",
        "source_id": "freesound:210383",
        "short_id": "fs210383",
        "sha256": "6c6ea8b2c0ff118958aec86ba189520a2969d24132d24d7073d061b28b8ef7bb",
    },
    {
        "filename": "freesound_213004_48k_mono.wav",
        "source_id": "freesound:213004",
        "short_id": "fs213004",
        "sha256": "c943c7bd8cc0505cc0952afbdfea208d9ff4403a3422877e7cc3250374802869",
    },
)

BLOCKED_SPEAKERS = {"vctk:p268", "vctk:p269", "vctk:p270"}
BLOCKED_NOISE_FAMILIES = {
    "freesound:125377",
    "freesound:137397",
    "freesound:237315",
    "bigsoundbank:macbook-trackpad",
}

VETO_PROFILE = {
    "speechThreshold": 0.1,
    "transientThreshold": 0.8,
    "minFrames": 3,
    "maxFrames": 6,
}
CONSERVATIVE_GATE = {
    "speechWindowToleranceDb": 0.1,
    "maxSpeechWindowRegressionRate": 0,
    "minWorstSpeechWindowDeltaDb": -0.1,
    "maxNoClickFalseVetoRate": 0.01,
    "maxCleanFalseVetoRate": 0.01,
    "minClickBurstVetoRecall": 0.5,
    "minMedianClickResidualImprovementDb": 0.5,
    "minMedianPauseOutputImprovementDb": 1,
    "maxAdditionalLatencyMs": 0,
}

HASH_KEYS = {
    "sha256",
    "prepared_sha256",
    "original_sha256",
    "contentsha256",
    "audiosha256",
    "inputsha256",
    "cleansha256",
    "targetsha256",
}
SPEAKER_KEYS = {"speaker", "speakergroup", "speakerid", "speaker_id"}
SOURCE_KEYS = {
    "path",
    "prepared_path",
    "original_path",
    "file",
    "sourceid",
    "source_id",
    "sourceurl",
    "source_url",
    "group",
    "family",
    "noise",
    "noisesource",
    "speech",
    "clean",
}
SKIPPED_METADATA_PREFIXES = ("excluded", "forbidden", "closed", "reserved", "candidate")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def pcm_sha256(samples: np.ndarray) -> str:
    return hashlib.sha256(np.asarray(samples, dtype="<f4").tobytes()).hexdigest()


def rms(samples: np.ndarray) -> float:
    if not len(samples):
        return 0.0
    return float(np.sqrt(np.mean(np.square(samples.astype(np.float64)))))


def dbfs(value: float) -> float:
    return float(20.0 * math.log10(max(float(value), 1e-20)))


def atomic_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    os.replace(temporary, path)


def normalized_path(value: str) -> str:
    return value.replace("\\", "/").rstrip("/").lower()


def speaker_token(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"(?:vctk:)?(p\d{3})", value.strip().lower())
    return "vctk:" + match.group(1) if match else None


def speaker_from_source_path(value: str) -> str | None:
    match = re.search(r"(?:^|[/\\])p(\d{3})(?:[/\\]|$)", value, re.IGNORECASE)
    if not match:
        match = re.search(r"\bp(\d{3})_\d+_mic1\.wav\b", value, re.IGNORECASE)
    return "vctk:p" + match.group(1) if match else None


def read_audio(path: Path) -> tuple[np.ndarray, dict[str, Any]]:
    samples, rate = sf.read(path, dtype="float64", always_2d=True)
    if rate != RATE or samples.shape[1] != 1:
        raise ValueError(f"{path}: expected mono 48 kHz, got {rate} Hz/{samples.shape[1]} ch")
    samples = samples[:, 0]
    if not np.isfinite(samples).all():
        raise ValueError(f"{path}: non-finite samples")
    if not len(samples):
        raise ValueError(f"{path}: empty audio")
    return samples, {
        "sampleRate": rate,
        "channels": 1,
        "frames": len(samples),
        "seconds": len(samples) / rate,
        "sourceRms": rms(samples),
        "sourcePeak": float(np.max(np.abs(samples))),
    }


def speech_activity(samples: np.ndarray) -> dict[str, int]:
    frame = 480  # 10 ms, only for deterministic labels/placement; never resampling.
    padding = (-len(samples)) % frame
    blocks = np.pad(samples, (0, padding)).reshape(-1, frame)
    block_rms = np.sqrt(np.mean(np.square(blocks), axis=1))
    threshold = max(float(block_rms.max()) * 0.06, 1e-6)
    active = block_rms >= threshold
    runs: list[tuple[int, int]] = []
    start: int | None = None
    for index, value in enumerate(active):
        if value and start is None:
            start = index
        elif not value and start is not None:
            runs.append((start, index))
            start = None
    if start is not None:
        runs.append((start, len(active)))
    runs = [run for run in runs if run[1] - run[0] >= 3]
    if not runs:
        raise ValueError("No 30 ms speech-activity run detected")
    active_start = runs[0][0] * frame
    active_end = min(len(samples), runs[-1][1] * frame)
    if active_end <= active_start:
        raise ValueError("Invalid speech-activity interval")
    return {
        "activityFrameSamples": frame,
        "activityThreshold": threshold,
        "activeStartSample": active_start,
        "activeEndSample": active_end,
        "wordOnsetProxySample": active_start,
        "midSpeechSample": (active_start + active_end) // 2,
    }


def known_audio_reference_index(
    output: Path, extra_manifests: Iterable[Path]
) -> dict[str, Any]:
    """Conservative prefilter so selection never picks a previously named utterance.

    This intentionally scans raw metadata tokens rather than trying to infer every
    historical schema. The structured audit below remains the blocking check.
    """
    roles, _ = discover_manifests(output, extra_manifests)
    hashes: set[str] = set()
    wav_names: set[str] = set()
    inspected = 0
    skipped: list[dict[str, Any]] = []
    hash_pattern = re.compile(rb"(?<![0-9A-Fa-f])[0-9A-Fa-f]{64}(?![0-9A-Fa-f])")
    wav_pattern = re.compile(rb"(?i)([a-z0-9_.-]+_mic1\.wav)")
    for paths in roles.values():
        for path in paths:
            try:
                if path.stat().st_size > MAX_MANIFEST_BYTES:
                    skipped.append({"path": str(path), "reason": "Over 64 MiB"})
                    continue
                body = path.read_bytes()
                inspected += 1
                hashes.update(match.group(0).decode("ascii").lower() for match in hash_pattern.finditer(body))
                wav_names.update(match.group(1).decode("ascii").lower() for match in wav_pattern.finditer(body))
            except OSError as error:
                skipped.append({"path": str(path), "reason": str(error)})
    return {
        "hashes": hashes,
        "wavNames": wav_names,
        "inspectedManifests": inspected,
        "skipped": skipped,
    }


def select_speech_sources(
    vctk_root: Path, reference_index: dict[str, Any]
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    selected: list[dict[str, Any]] = []
    selection: dict[str, Any] = {
        "algorithm": (
            "Only *_mic1.wav from p295/p300/p302; mono 48 kHz; full-file duration "
            "4.0-5.5 s; exclude any content SHA or mic1 filename named in discovered "
            "training/eval/historical manifests; four smallest remaining content SHA-256 "
            "values per speaker; seeded shuffle for scene assignment. No speech looping "
            "or time stretching."
        ),
        "seed": SEED,
        "knownReferencePrefilter": {
            "inspectedManifests": reference_index["inspectedManifests"],
            "knownContentHashes": len(reference_index["hashes"]),
            "knownMic1Filenames": len(reference_index["wavNames"]),
            "skipped": reference_index["skipped"],
        },
        "speakers": {},
    }
    rng = random.Random(SEED)
    for speaker in SPEAKERS:
        folder = vctk_root / speaker
        if not folder.is_dir():
            raise ValueError(f"Missing VCTK speaker directory: {folder}")
        eligible: list[tuple[str, Path, dict[str, Any]]] = []
        excluded_references: list[dict[str, str]] = []
        mic1_count = 0
        for path in sorted(folder.glob("*_mic1.wav")):
            mic1_count += 1
            if not re.fullmatch(rf"{speaker}_\d+_mic1\.wav", path.name):
                raise ValueError(f"Speaker/filename conflict: {path}")
            info = sf.info(path)
            if (
                info.samplerate != RATE
                or info.channels != 1
                or not MIN_SPEECH_SECONDS <= info.duration <= MAX_SPEECH_SECONDS
            ):
                continue
            digest = sha256_file(path)
            reasons = []
            if digest in reference_index["hashes"]:
                reasons.append("content-sha")
            if path.name.lower() in reference_index["wavNames"]:
                reasons.append("mic1-filename")
            if reasons:
                excluded_references.append({"file": path.name, "sha256": digest, "reasons": reasons})
                continue
            eligible.append((digest, path, {"frames": info.frames, "seconds": info.duration}))
        if len(eligible) < SPEECH_FILES_PER_SPEAKER:
            raise ValueError(f"Need {SPEECH_FILES_PER_SPEAKER} unreferenced eligible files for {speaker}")
        chosen = sorted(eligible, key=lambda row: (row[0], row[1].name))[:SPEECH_FILES_PER_SPEAKER]
        rng.shuffle(chosen)
        selection["speakers"][speaker] = {
            "mic1FilesPresent": mic1_count,
            "eligibleFiles": len(eligible),
            "excludedKnownReferences": excluded_references,
            "selectedBeforeSeededShuffle": [row[1].name for row in sorted(chosen)],
            "selectedAfterSeededShuffle": [row[1].name for row in chosen],
        }
        for digest, path, info in chosen:
            samples, audio_info = read_audio(path)
            activity = speech_activity(samples)
            row = {
                "sourceId": f"vctk:{speaker}:{path.stem}",
                "kind": "speech",
                "path": str(path.resolve()),
                "sha256": digest,
                "speakerGroup": speaker,
                "speakerToken": f"vctk:{speaker}",
                "microphone": "mic1",
                "use": "full-file",
                "offsetSamples": 0,
                "provenanceReviewed": True,
                "deviceGroup": None,
                **audio_info,
                **activity,
            }
            if audio_info["frames"] != info["frames"]:
                raise ValueError(f"Audio metadata changed while reading {path}")
            selected.append(row)
    return selected, selection


def load_mouse_manifest_rows() -> dict[str, dict[str, Any]]:
    rows: dict[str, dict[str, Any]] = {}
    with MOUSE_MANIFEST.open("r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            row = json.loads(line)
            prepared = normalized_path(str(row.get("prepared_path", "")))
            for spec in MOUSE_SPECS:
                if prepared.endswith("/" + spec["filename"].lower()):
                    if spec["source_id"] in rows:
                        raise ValueError(f"Duplicate mouse manifest row: {spec['source_id']}")
                    rows[spec["source_id"]] = row
    return rows


def select_mouse_sources(mouse_root: Path) -> list[dict[str, Any]]:
    manifest_rows = load_mouse_manifest_rows()
    selected: list[dict[str, Any]] = []
    for spec in MOUSE_SPECS:
        path = mouse_root / spec["filename"]
        if not path.is_file():
            raise ValueError(f"Missing provisional mouse source: {path}")
        digest = sha256_file(path)
        if digest != spec["sha256"]:
            raise ValueError(f"Mouse SHA-256 mismatch for {path}: {digest}")
        manifest_row = manifest_rows.get(spec["source_id"])
        if not manifest_row:
            raise ValueError(f"Missing curated manifest provenance: {spec['source_id']}")
        if manifest_row.get("prepared_sha256") != digest:
            raise ValueError(f"Curated/prepared SHA mismatch: {spec['source_id']}")
        if manifest_row.get("split") != "test" or manifest_row.get("kind") != "real_mouse":
            raise ValueError(f"Unexpected curated role: {spec['source_id']}")
        samples, audio_info = read_audio(path)
        candidates = [int(value) for value in manifest_row.get("event_candidates_samples", [])]
        if not candidates:
            raise ValueError(f"No detected event candidates: {spec['source_id']}")
        if candidates != sorted(set(candidates)) or candidates[0] < 0 or candidates[-1] >= len(samples):
            raise ValueError(f"Invalid event candidate offsets: {spec['source_id']}")
        if len(candidates) >= 4:
            indices = sorted({round(index * (len(candidates) - 1) / 3) for index in range(4)})
        else:
            indices = list(range(len(candidates)))
        stems: list[dict[str, Any]] = []
        for stem_index, candidate_index in enumerate(indices):
            candidate = candidates[candidate_index]
            local_start = max(0, candidate - 240)
            local_end = min(len(samples), candidate + 241)
            peak = local_start + int(np.argmax(np.abs(samples[local_start:local_end])))
            source_start = max(0, peak - 480)  # 10 ms pre-roll.
            source_end = min(len(samples), peak + 1920)  # 40 ms tail.
            stem = samples[source_start:source_end].copy()
            stem_peak = float(np.max(np.abs(stem)))
            if stem_peak <= 1e-9:
                raise ValueError(f"Silent event stem: {spec['source_id']} candidate {candidate}")
            stems.append(
                {
                    "stemId": f"{spec['short_id']}-event-{stem_index:02d}",
                    "candidateIndex": candidate_index,
                    "candidateSample": candidate,
                    "peakSample": peak,
                    "sourceOffsetSample": source_start,
                    "sourceStartSample": source_start,
                    "sourceEndSample": source_end,
                    "lengthSamples": len(stem),
                    "peakOffsetSample": peak - source_start,
                    "stemPeak": stem_peak,
                    "stemRms": rms(stem),
                    "pcmSha256": pcm_sha256(stem),
                    "detection": (
                        "Curated event_candidates_samples; local absolute peak verified "
                        "within +/-5 ms; 10 ms pre-roll and 40 ms tail."
                    ),
                }
            )
        family_row = {
            "path": str(path),
            "sourceUrl": manifest_row.get("source_url", ""),
            "group": manifest_row.get("group", ""),
        }
        family = canonical_family(family_row)
        aliases = recording_aliases(family_row)
        if family != spec["source_id"] or family not in aliases:
            raise ValueError(f"Canonical mouse identity conflict: {spec['source_id']}")
        selected.append(
            {
                "sourceId": spec["source_id"],
                "shortId": spec["short_id"],
                "kind": "noise",
                "path": str(path.resolve()),
                "sha256": digest,
                "canonicalFamily": family,
                "familyTokens": [family],
                "recordingAliases": sorted(aliases),
                "sourceUrl": manifest_row.get("source_url"),
                "license": manifest_row.get("license_url"),
                "curatedSplit": manifest_row.get("split"),
                "curatedKind": manifest_row.get("kind"),
                "use": "detected-event-stems-only",
                "eventCandidateCount": len(candidates),
                "eventStems": stems,
                "provenanceReviewed": True,
                "deviceGroup": None,
                **audio_info,
            }
        )
    return selected


def speech_placement(source: dict[str, Any], level: str, prefix_seconds: float) -> dict[str, Any]:
    target = 10 ** (SPEECH_LEVELS_DBFS[level] / 20)
    scene_scale = math.sqrt(source["frames"] / SCENE_FRAMES)
    requested_gain = target / max(source["sourceRms"] * scene_scale, 1e-20)
    gain = min(requested_gain, SPEECH_PEAK_CAP / max(source["sourcePeak"], 1e-20))
    planned_rms = source["sourceRms"] * gain * scene_scale
    return {
        "speechGain": gain,
        "requestedGain": requested_gain,
        "speechPeak": source["sourcePeak"] * gain,
        "plannedSpeechRms": planned_rms,
        "plannedSpeechRmsDbfs": dbfs(planned_rms),
        "speechPeakLimited": gain < requested_gain,
        "prefixSeconds": prefix_seconds,
        "prefixSamples": round(prefix_seconds * RATE),
    }


def event_placement(
    mouse: dict[str, Any],
    stem: dict[str, Any],
    destination_peak: int,
    context: str,
    level: str,
    phase_shift_samples: int = 0,
) -> dict[str, Any]:
    destination_start = destination_peak - stem["peakOffsetSample"]
    destination_end = destination_start + stem["lengthSamples"]
    if destination_start < 0 or destination_end > SCENE_FRAMES:
        raise ValueError(f"Event stem outside scene: {mouse['sourceId']} at {destination_peak}")
    requested_peak = MOUSE_PEAKS[level]
    normalized_rms = stem["stemRms"] * requested_peak / stem["stemPeak"]
    return {
        "context": context,
        "mouseSourceId": mouse["sourceId"],
        "stemId": stem["stemId"],
        "sourceOffsetSample": stem["sourceOffsetSample"],
        "sourceStartSample": stem["sourceStartSample"],
        "sourceEndSample": stem["sourceEndSample"],
        "sourcePeakSample": stem["peakSample"],
        "sourceLengthSamples": stem["lengthSamples"],
        "destinationStartSample": destination_start,
        "destinationPeakSample": destination_peak,
        "destinationEndSample": destination_end,
        "at": destination_peak,
        "atSeconds": destination_peak / RATE,
        "requestedNoisePeak": requested_peak,
        "plannedNoisePeak": requested_peak,
        "plannedEventRms": normalized_rms,
        "plannedEventRmsDbfs": dbfs(normalized_rms),
        "phaseShiftSamples": phase_shift_samples,
        "phase": {
            "method": "integer-sample event translation",
            "samples": phase_shift_samples,
            "milliseconds": phase_shift_samples / RATE * 1000,
            "wrap": False,
        },
    }


def make_scene(
    name: str,
    kind: str,
    level: str,
    speech: dict[str, Any],
    prefix_seconds: float,
    mouse_sources: list[dict[str, Any]],
    events: list[dict[str, Any]],
    phase_shift_samples: int = 0,
) -> dict[str, Any]:
    placement = speech_placement(speech, level, prefix_seconds)
    if events:
        intervals = sorted((event["destinationStartSample"], event["destinationEndSample"]) for event in events)
        if any(intervals[index][1] > intervals[index + 1][0] for index in range(len(intervals) - 1)):
            raise ValueError(f"Overlapping event stems are not allowed: {name}")
        noise_energy = sum(event["plannedEventRms"] ** 2 * event["sourceLengthSamples"] for event in events)
        noise_rms = math.sqrt(noise_energy / SCENE_FRAMES)
        planned_snr = dbfs(placement["plannedSpeechRms"]) - dbfs(noise_rms)
    else:
        noise_rms = 0.0
        planned_snr = None
    unique_mouse_ids = list(dict.fromkeys(event["mouseSourceId"] for event in events))
    return {
        "name": name,
        "kind": kind,
        "level": level,
        "finalOnly": True,
        "speaker": speech["speakerGroup"],
        "speakerGroup": speech["speakerGroup"],
        "speechSourceId": speech["sourceId"],
        "speechSourcePath": speech["path"],
        "speechSourceSha256": speech["sha256"],
        "speechOffsetSample": 0,
        "speechOffsetSeconds": 0.0,
        "speechUse": "full-file",
        "requestedSpeechRmsDbfs": SPEECH_LEVELS_DBFS[level],
        "plannedSpeechRmsDbfs": placement["plannedSpeechRmsDbfs"],
        "actualSpeechRmsDbfs": None,
        "speechRmsDefinition": "Whole 7 s clean scene, including prefix and trailing silence",
        "speechGain": placement["speechGain"],
        "speechPeak": placement["speechPeak"],
        "speechPeakLimited": placement["speechPeakLimited"],
        "prefixSeconds": prefix_seconds,
        "prefixSamples": placement["prefixSamples"],
        "mouseSourceIds": unique_mouse_ids,
        "mouseSourcePaths": [mouse["path"] for mouse in mouse_sources],
        "noise": unique_mouse_ids[0] if len(unique_mouse_ids) == 1 else (",".join(unique_mouse_ids) or None),
        "requestedNoisePeak": max((event["requestedNoisePeak"] for event in events), default=0.0),
        "noisePeak": None,
        "noisePeakDbfs": None,
        "snrDb": None,
        "plannedSnrDb": planned_snr,
        "snrDefinition": "Whole-scene clean RMS divided by whole-scene event-stem RMS",
        "phaseShiftSamples": phase_shift_samples,
        "phase": {
            "method": "integer-sample event translation",
            "samples": phase_shift_samples,
            "milliseconds": phase_shift_samples / RATE * 1000,
            "wrap": False,
        },
        "eventPositions": events,
        "hints": [
            {
                "at": event["at"],
                "kind": "mouse",
                "sourceId": event["mouseSourceId"],
                "stemId": event["stemId"],
                "context": event["context"],
                "phaseShiftSamples": event["phaseShiftSamples"],
            }
            for event in events
        ],
        "syntheticMixture": bool(events),
        "inputSha256": None,
        "cleanSha256": None,
    }


def build_scene_matrix(
    speech_sources: list[dict[str, Any]], mouse_sources: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    by_speaker = {
        speaker: [source for source in speech_sources if source["speakerGroup"] == speaker]
        for speaker in SPEAKERS
    }
    mouse_by_id = {source["sourceId"]: source for source in mouse_sources}
    scenes: list[dict[str, Any]] = []

    # Six paired clean controls: normal and quiet for each allowed speaker.
    for speaker_index, speaker in enumerate(SPEAKERS):
        for level_index, level in enumerate(("normal", "quiet")):
            speech = by_speaker[speaker][level_index]
            name = f"final-clean-{level}-{speaker}-{level_index + 1:02d}"
            scenes.append(make_scene(name, "clean", level, speech, PREFIXES_SECONDS[speaker_index], [], []))

    # Twelve prefix-pause clicks and twelve clicks under active speech.
    for mouse_index, mouse in enumerate(mouse_sources):
        stems = mouse["eventStems"]
        for speaker_index, speaker in enumerate(SPEAKERS):
            normal = (mouse_index + speaker_index) % 2 == 0
            level = "normal" if normal else "quiet"
            prefix = PREFIXES_SECONDS[(mouse_index + speaker_index) % len(PREFIXES_SECONDS)]
            speech = by_speaker[speaker][(mouse_index + speaker_index) % 4]
            pause_peak = round((prefix - 0.60) * RATE)
            stem = stems[(mouse_index + speaker_index) % len(stems)]
            event = event_placement(mouse, stem, pause_peak, "pause", level)
            name = f"final-mouse-pause-{mouse['shortId']}-{speaker}-{level}"
            scenes.append(make_scene(name, "mouse-pause", level, speech, prefix, [mouse], [event]))

            level = "quiet" if normal else "normal"
            prefix = PREFIXES_SECONDS[(mouse_index + speaker_index + 1) % len(PREFIXES_SECONDS)]
            speech = by_speaker[speaker][(mouse_index + speaker_index + 1) % 4]
            speech_peak = prefix * RATE + speech["midSpeechSample"]
            stem = stems[(mouse_index + 2 * speaker_index) % len(stems)]
            event = event_placement(mouse, stem, round(speech_peak), "speech", level)
            name = f"final-mouse-speech-{mouse['shortId']}-{speaker}-{level}"
            scenes.append(make_scene(name, "mouse-speech", level, speech, prefix, [mouse], [event]))

    # Six clicks aligned to an energy-derived first-word onset proxy.
    for speaker_index, speaker in enumerate(SPEAKERS):
        for variant in range(2):
            level = "normal" if variant == 0 else "quiet"
            mouse_index = (speaker_index * 2 + variant) % len(mouse_sources)
            mouse = mouse_sources[mouse_index]
            speech = by_speaker[speaker][(speaker_index + variant + 2) % 4]
            prefix = PREFIXES_SECONDS[(speaker_index + variant) % len(PREFIXES_SECONDS)]
            onset = round(prefix * RATE + speech["wordOnsetProxySample"])
            stem = mouse["eventStems"][(speaker_index + variant) % len(mouse["eventStems"])]
            event = event_placement(mouse, stem, onset, "word-onset-proxy", level)
            name = f"final-word-onset-{mouse['shortId']}-{speaker}-{level}"
            scenes.append(make_scene(name, "mouse-word-onset", level, speech, prefix, [mouse], [event]))

    # Six three-click scenes, using three distinct recorded stems from one source.
    for speaker_index, speaker in enumerate(SPEAKERS):
        for variant in range(2):
            level = "normal" if variant == 0 else "quiet"
            mouse_index = (speaker_index + variant + 1) % len(mouse_sources)
            mouse = mouse_sources[mouse_index]
            speech = by_speaker[speaker][(speaker_index + variant) % 4]
            prefix = PREFIXES_SECONDS[(speaker_index + variant + 1) % len(PREFIXES_SECONDS)]
            active_start = round(prefix * RATE + speech["activeStartSample"])
            active_end = round(prefix * RATE + speech["activeEndSample"])
            positions = [active_start, (active_start + active_end) // 2, active_end - 960]
            stems = mouse["eventStems"]
            if len(stems) < 3:
                raise ValueError(f"Need three event stems for multiple-click scene: {mouse['sourceId']}")
            stem_indices = sorted({0, len(stems) // 2, len(stems) - 1})
            events = [
                event_placement(mouse, stems[stem_index], position, "speech", level)
                for stem_index, position in zip(stem_indices, positions)
            ]
            name = f"final-multiple-{mouse['shortId']}-{speaker}-{level}"
            scenes.append(make_scene(name, "mouse-multiple", level, speech, prefix, [mouse], events))

    # Six small timing/phase shifts, with the same no-wrap translation rule.
    phase_shifts = (1, 120, 240, 360, 480, 960)
    for speaker_index, speaker in enumerate(SPEAKERS):
        for variant in range(2):
            level = "normal" if variant == 0 else "quiet"
            mouse_index = (speaker_index + variant) % len(mouse_sources)
            mouse = mouse_sources[mouse_index]
            speech = by_speaker[speaker][(speaker_index + 2 * variant) % 4]
            prefix = PREFIXES_SECONDS[(speaker_index + variant) % len(PREFIXES_SECONDS)]
            shift = phase_shifts[speaker_index * 2 + variant]
            base = round(prefix * RATE + speech["midSpeechSample"])
            stem = mouse["eventStems"][(speaker_index + variant + 1) % len(mouse["eventStems"])]
            event = event_placement(mouse, stem, base + shift, "speech", level, shift)
            name = f"final-phase-{mouse['shortId']}-{speaker}-{level}-{shift}sm"
            scenes.append(make_scene(name, "mouse-phase", level, speech, prefix, [mouse], [event], shift))

    validate_scene_matrix(scenes, speech_sources, mouse_sources)
    return scenes


def validate_scene_matrix(
    scenes: list[dict[str, Any]],
    speech_sources: list[dict[str, Any]],
    mouse_sources: list[dict[str, Any]],
) -> None:
    if len(scenes) != 48:
        raise ValueError(f"Expected 48 scenes, got {len(scenes)}")
    names = [scene["name"] for scene in scenes]
    if len(names) != len(set(names)):
        raise ValueError("Duplicate scene names")
    expected_kinds = {
        "clean": 6,
        "mouse-pause": 12,
        "mouse-speech": 12,
        "mouse-word-onset": 6,
        "mouse-multiple": 6,
        "mouse-phase": 6,
    }
    if Counter(scene["kind"] for scene in scenes) != Counter(expected_kinds):
        raise ValueError("Scene category matrix changed")
    if Counter(scene["level"] for scene in scenes) != Counter({"normal": 24, "quiet": 24}):
        raise ValueError("Scene level matrix changed")
    if Counter(scene["speaker"] for scene in scenes) != Counter({speaker: 16 for speaker in SPEAKERS}):
        raise ValueError("Scene speaker matrix changed")
    if sum(len(scene["hints"]) for scene in scenes) != 54:
        raise ValueError("Expected 54 click events")
    speech_ids = {source["sourceId"] for source in speech_sources}
    mouse_ids = {source["sourceId"] for source in mouse_sources}
    for scene in scenes:
        prefix = scene["prefixSamples"]
        if scene["speechOffsetSample"] != 0 or prefix < 0:
            raise ValueError(f"Invalid speech placement: {scene['name']}")
        if scene["speechSourceId"] not in speech_ids:
            raise ValueError(f"Unknown speech source: {scene['name']}")
        if not set(scene["mouseSourceIds"]) <= mouse_ids:
            raise ValueError(f"Unknown mouse source: {scene['name']}")
        if len(scene["hints"]) != len(scene["eventPositions"]):
            raise ValueError(f"Hint/event mismatch: {scene['name']}")
        if scene["kind"] == "clean" and scene["hints"]:
            raise ValueError(f"Clean control has click hints: {scene['name']}")
        if scene["kind"] != "clean" and not scene["hints"]:
            raise ValueError(f"Click scene has no hints: {scene['name']}")
        for event in scene["eventPositions"]:
            if event["at"] != event["destinationPeakSample"]:
                raise ValueError(f"Event position mismatch: {scene['name']}")
            if event["destinationStartSample"] < 0 or event["destinationEndSample"] > SCENE_FRAMES:
                raise ValueError(f"Event outside scene: {scene['name']}")
        if scene["speechPeak"] + scene["requestedNoisePeak"] > INPUT_PEAK_CAP:
            raise ValueError(f"Planned peak cap exceeded: {scene['name']}")


def scene_summary(scenes: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "totalScenes": len(scenes),
        "durationSeconds": DURATION_SECONDS,
        "sampleRate": RATE,
        "byKind": dict(sorted(Counter(scene["kind"] for scene in scenes).items())),
        "byLevel": dict(sorted(Counter(scene["level"] for scene in scenes).items())),
        "bySpeaker": dict(sorted(Counter(scene["speaker"] for scene in scenes).items())),
        "byMouseSource": dict(
            sorted(
                Counter(
                    source_id
                    for scene in scenes
                    for source_id in scene["mouseSourceIds"]
                ).items()
            )
        ),
        "clickEvents": sum(len(scene["hints"]) for scene in scenes),
        "phaseShiftSamples": sorted({scene["phaseShiftSamples"] for scene in scenes}),
        "estimatedFloatWavBytes": len(scenes) * 2 * SCENE_FRAMES * 4,
        "mouseUsage": "Detected event stems only; no resize, tile, loop, repeat, or circular wrap.",
    }


def is_relative_to(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def discover_manifests(output: Path, extra: Iterable[Path]) -> tuple[dict[str, list[Path]], dict[str, Any]]:
    output = output.resolve()
    repo_output = REPO_ROOT / "output"
    training: list[Path] = []
    evaluation: list[Path] = []
    historical: list[Path] = []
    inventories: list[Path] = []

    for path in repo_output.glob("**/training-sources.json"):
        if is_relative_to(path.resolve(), output):
            continue
        if "playwright" in {part.lower() for part in path.parts}:
            historical.append(path)
        else:
            training.append(path)
    for pattern in ("**/cases.json", "**/corpus.json"):
        for path in repo_output.glob(pattern):
            if not is_relative_to(path.resolve(), output):
                evaluation.append(path)

    external_candidates = (
        EXTERNAL_TRAINING_ROOT / "data/mechanical48/manifest.json",
        EXTERNAL_TRAINING_ROOT / "data/mechanical48/freesound-manifest.json",
        EXTERNAL_TRAINING_ROOT / "data/mechanical48/esc50-manifest.json",
        EXTERNAL_TRAINING_ROOT / "data/native48/manifest.json",
        EXTERNAL_TRAINING_ROOT / "manifests/stage1-general-baseline-current-generator.json",
        EXTERNAL_TRAINING_ROOT / "manifests/stage2-click-baseline-stage1.json",
    )
    inventories.extend(path for path in external_candidates if path.is_file())

    roles = {
        "current-training": training,
        "known-evaluation": evaluation,
        "historical-reference-only": historical,
        "external-inventory": inventories,
        "explicit": [path.resolve() for path in extra],
    }
    seen: set[str] = set()
    for role, paths in roles.items():
        unique: list[Path] = []
        for path in sorted(paths, key=lambda value: str(value).lower()):
            key = normalized_path(str(path.resolve()))
            if key not in seen:
                seen.add(key)
                unique.append(path.resolve())
        roles[role] = unique
    scope = {
        "currentTraining": "output/**/training-sources.json except output/playwright/**",
        "knownEvaluation": "output/**/cases.json and output/**/corpus.json",
        "historicalReferenceOnly": (
            "output/playwright/**/training-sources.json; speaker-only references are reported "
            "but do not redefine the current candidate lineage. Content/family/path reuse still blocks."
        ),
        "externalInventory": "Pinned local mechanical48/native48/stage manifests when present",
        "excludedMetadataKeys": list(SKIPPED_METADATA_PREFIXES),
        "maxManifestBytes": MAX_MANIFEST_BYTES,
    }
    return roles, scope


def source_string(value: str, key: str | None) -> bool:
    lowered = value.lower()
    return (
        (key is not None and key.lower() in SOURCE_KEYS)
        or lowered.endswith(".wav")
        or "freesound.org/" in lowered
        or "/sounds/" in lowered
    )


def audit_sources(
    sources: list[dict[str, Any]], output: Path, extra_manifests: Iterable[Path]
) -> dict[str, Any]:
    selected_hashes = {source["sha256"]: source["sourceId"] for source in sources}
    selected_speakers = {
        source["speakerToken"]: source["sourceId"]
        for source in sources
        if source["kind"] == "speech"
    }
    selected_families = {
        family: source["sourceId"]
        for source in sources
        if source["kind"] == "noise"
        for family in source["familyTokens"]
    }
    selected_paths = {
        normalized_path(source["path"]): source["sourceId"] for source in sources
    }
    selected_basenames = {
        Path(source["path"]).name.lower(): source["sourceId"] for source in sources
    }
    matches: list[dict[str, Any]] = []

    def add_match(
        role: str,
        manifest: Path,
        manifest_sha: str,
        json_path: str,
        match_type: str,
        token: str,
        source_id: str,
        value: Any,
    ) -> None:
        matches.append(
            {
                "role": role,
                "manifest": str(manifest),
                "manifestSha256": manifest_sha,
                "jsonPath": json_path,
                "matchType": match_type,
                "token": token,
                "sourceId": source_id,
                "value": value if isinstance(value, str) else repr(value),
            }
        )

    def inspect_string(
        value: str,
        role: str,
        manifest: Path,
        manifest_sha: str,
        json_path: str,
        key: str | None,
    ) -> None:
        if key is not None and key.lower() in SPEAKER_KEYS:
            token = speaker_token(value)
            if token in selected_speakers:
                add_match(role, manifest, manifest_sha, json_path, "speaker", token, selected_speakers[token], value)
        if not source_string(value, key):
            return
        token = speaker_from_source_path(value)
        if token in selected_speakers:
            add_match(role, manifest, manifest_sha, json_path, "speaker", token, selected_speakers[token], value)
        normalized = normalized_path(value)
        if normalized in selected_paths:
            add_match(role, manifest, manifest_sha, json_path, "path", normalized, selected_paths[normalized], value)
        basename = Path(value.replace("\\", "/")).name.lower()
        if basename in selected_basenames:
            add_match(role, manifest, manifest_sha, json_path, "path", basename, selected_basenames[basename], value)
        aliases = recording_aliases({"path": value})
        for alias in aliases:
            if alias in selected_families:
                add_match(role, manifest, manifest_sha, json_path, "family", alias, selected_families[alias], value)
        if normalized in selected_families:
            add_match(role, manifest, manifest_sha, json_path, "family", normalized, selected_families[normalized], value)
        match = re.search(r"freesound[:/_-](\d+)", value.lower())
        if match:
            alias = "freesound:" + match.group(1)
            if alias in selected_families:
                add_match(role, manifest, manifest_sha, json_path, "family", alias, selected_families[alias], value)

    def walk(
        value: Any,
        role: str,
        manifest: Path,
        manifest_sha: str,
        json_path: str = "$",
        key: str | None = None,
    ) -> None:
        if isinstance(value, dict):
            for child_key, child in value.items():
                if str(child_key).lower().startswith(SKIPPED_METADATA_PREFIXES):
                    continue
                child_path = f"{json_path}.{child_key}"
                if str(child_key).lower() in HASH_KEYS and isinstance(child, str):
                    digest = child.lower()
                    if digest in selected_hashes:
                        add_match(
                            role,
                            manifest,
                            manifest_sha,
                            child_path,
                            "content-sha",
                            digest,
                            selected_hashes[digest],
                            child,
                        )
                if str(child_key).lower() in SPEAKER_KEYS:
                    token = speaker_token(child)
                    if token in selected_speakers:
                        add_match(
                            role,
                            manifest,
                            manifest_sha,
                            child_path,
                            "speaker",
                            token,
                            selected_speakers[token],
                            child,
                        )
                walk(child, role, manifest, manifest_sha, child_path, str(child_key))
        elif isinstance(value, list):
            for index, child in enumerate(value):
                walk(child, role, manifest, manifest_sha, f"{json_path}[{index}]", key)
        elif isinstance(value, str):
            inspect_string(value, role, manifest, manifest_sha, json_path, key)

    roles, scope = discover_manifests(output, extra_manifests)
    inspected: list[dict[str, Any]] = []
    gaps: list[dict[str, Any]] = []
    for role, paths in roles.items():
        for path in paths:
            try:
                size = path.stat().st_size
                if size > MAX_MANIFEST_BYTES:
                    gaps.append({"path": str(path), "role": role, "reason": "Over 64 MiB; not parsed"})
                    continue
                body = path.read_bytes()
                digest = hashlib.sha256(body).hexdigest()
                data = json.loads(body.decode("utf-8"))
                inspected.append(
                    {"path": str(path), "role": role, "sha256": digest, "bytes": size}
                )
                walk(data, role, path, digest)
            except (OSError, UnicodeError, ValueError) as error:
                gaps.append({"path": str(path), "role": role, "reason": str(error)})

    # The curated mouse manifest is provenance, not exposure for its own test rows.
    # Its train/dev rows are blocking evidence if they reuse a selected source.
    curated_sha = sha256_file(MOUSE_MANIFEST)
    curated_rows = load_mouse_manifest_rows()
    curated_train_dev_count = 0
    with MOUSE_MANIFEST.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            row = json.loads(line)
            if row.get("split") not in {"train", "dev"}:
                continue
            curated_train_dev_count += 1
            row_path = f"$.jsonl[{line_number}]"
            for hash_key in ("prepared_sha256", "original_sha256"):
                digest = str(row.get(hash_key, "")).lower()
                if digest in selected_hashes:
                    add_match(
                        "curated-train-dev",
                        MOUSE_MANIFEST,
                        curated_sha,
                        f"{row_path}.{hash_key}",
                        "content-sha",
                        digest,
                        selected_hashes[digest],
                        row.get(hash_key),
                    )
            family_row = {
                "path": row.get("prepared_path", ""),
                "sourceUrl": row.get("source_url", ""),
                "group": row.get("group", ""),
            }
            try:
                family = canonical_family(family_row)
            except ValueError:
                family = None
            aliases = recording_aliases(family_row)
            if family:
                aliases.add(family)
            for alias in aliases:
                if alias in selected_families:
                    add_match(
                        "curated-train-dev",
                        MOUSE_MANIFEST,
                        curated_sha,
                        row_path,
                        "family",
                        alias,
                        selected_families[alias],
                        row.get("prepared_path"),
                    )
    inspected.append(
        {
            "path": str(MOUSE_MANIFEST),
            "role": "curated-provenance-and-train-dev-check",
            "sha256": curated_sha,
            "bytes": MOUSE_MANIFEST.stat().st_size,
            "selectedTestRows": len(curated_rows),
            "trainDevRowsChecked": curated_train_dev_count,
        }
    )

    final_tokens: dict[str, list[str]] = {}
    for source in sources:
        if source["kind"] == "speech":
            policy_row = {
                "kind": "speech",
                "sha256": source["sha256"],
                "speakerGroup": source["speakerGroup"],
            }
        else:
            policy_row = {
                "kind": "noise",
                "sha256": source["sha256"],
                "familyTokens": source["familyTokens"],
            }
        final_tokens[source["sourceId"]] = sorted(identities(policy_row, require_device=False))
        blocked = BLOCKED_SPEAKERS if source["kind"] == "speech" else BLOCKED_NOISE_FAMILIES
        overlap = blocked & (
            {source["speakerToken"]} if source["kind"] == "speech" else set(source["familyTokens"])
        )
        if overlap:
            raise ValueError(f"Final source uses a blocked identity: {sorted(overlap)}")

    blocking = [
        match
        for match in matches
        if match["role"] != "historical-reference-only"
        or match["matchType"] != "speaker"
    ]
    if blocking:
        summary = json.dumps(blocking[:20], indent=2, ensure_ascii=False)
        raise ValueError(f"Final source overlaps audited training/evaluation metadata:\n{summary}")
    historical_speaker = [
        match
        for match in matches
        if match["role"] == "historical-reference-only" and match["matchType"] == "speaker"
    ]
    per_source: list[dict[str, Any]] = []
    for source in sources:
        source_matches = [match for match in matches if match["sourceId"] == source["sourceId"]]
        per_source.append(
            {
                "sourceId": source["sourceId"],
                "kind": source["kind"],
                "sha256": source["sha256"],
                "identities": final_tokens[source["sourceId"]],
                "blockingMatches": [],
                "historicalSpeakerMatches": [
                    match for match in source_matches if match["matchType"] == "speaker"
                ],
            }
        )
    if not roles["current-training"] or not roles["known-evaluation"]:
        gaps.append(
            {
                "reason": "Expected both current-training and known-evaluation manifest groups to be non-empty",
            }
        )
    return {
        "status": (
            "passed-with-historical-speaker-references"
            if historical_speaker
            else "passed-within-bounded-scope"
        ),
        "sourceDisjointWithinAuditedScope": True,
        "globalHistoricalAbsenceVerified": False,
        "historyReviewed": False,
        "historyReviewBoundary": (
            "Bounded metadata audit only. Current candidate training/eval manifests are blocking. "
            "Legacy Playground/Playwright training is reported separately; speaker-only historical "
            "references do not prove current-lineage reuse, but global never-exposed status is not claimed."
        ),
        "deviceRigDisjoint": {
            "verified": False,
            "status": "unverified",
            "reason": "No rig_id, deviceGroup, microphone model, room, or distance metadata.",
        },
        "scope": scope,
        "manifestRoleCounts": {role: len(paths) for role, paths in roles.items()},
        "inspectedManifests": inspected,
        "manifestGaps": gaps,
        "matches": matches,
        "historicalSpeakerReferenceCount": len(historical_speaker),
        "sources": per_source,
        "policyHelper": "voice_eval_policy.identities(require_device=False)",
        "contractHelper": "voice_source_contract.canonical_family/recording_aliases",
        "validateFinalSourcesCalled": False,
        "validateFinalSourcesReason": "history_reviewed cannot honestly be asserted by this bounded audit",
    }


def build_plan(output: Path, vctk_root: Path, mouse_root: Path, extra_manifests: Iterable[Path]) -> dict[str, Any]:
    reference_index = known_audio_reference_index(output, extra_manifests)
    speech_sources, selection = select_speech_sources(vctk_root, reference_index)
    mouse_sources = select_mouse_sources(mouse_root)
    sources = speech_sources + mouse_sources
    audit = audit_sources(sources, output, extra_manifests)
    scenes = build_scene_matrix(speech_sources, mouse_sources)
    scripts = REPO_ROOT / "client/scripts"
    runner_path = scripts / "smartnet-transient-veto-corpus.mjs"
    aux_path = scripts / "smartnet-aux-audit.mjs"
    veto_path = scripts / "transient-veto.mjs"
    for path in (runner_path, aux_path, veto_path):
        if not path.is_file():
            raise ValueError(f"Missing current runner dependency: {path}")
    plan = {
        "schema": "smartnet-final-click-veto-holdout-plan-v1",
        "status": "frozen",
        "audioGenerated": False,
        "seed": SEED,
        "outputDirectory": str(output.resolve()),
        "sampleRate": RATE,
        "durationSeconds": DURATION_SECONDS,
        "sceneFrames": SCENE_FRAMES,
        "speakerAllowlist": list(SPEAKERS),
        "speechMicrophoneAllowlist": ["mic1"],
        "sourceSelection": selection,
        "sources": sources,
        "sceneMatrix": scene_summary(scenes),
        "scenes": scenes,
        "sourceAudit": audit,
        "scriptSha256": sha256_file(SCRIPT_PATH),
        "helperSha256": {
            "voice_source_contract.py": sha256_file(SCRIPT_PATH.with_name("voice_source_contract.py")),
            "voice_eval_policy.py": sha256_file(SCRIPT_PATH.with_name("voice_eval_policy.py")),
        },
        "runnerFreeze": {
            "runner": str(runner_path),
            "runnerSha256": sha256_file(runner_path),
            "auxiliaryAudit": str(aux_path),
            "auxiliaryAuditSha256": sha256_file(aux_path),
            "vetoPolicy": str(veto_path),
            "vetoPolicySha256": sha256_file(veto_path),
            "profile": VETO_PROFILE,
            "conservativeGate": CONSERVATIVE_GATE,
            "note": "Frozen before generation; do not tune on final results.",
        },
        "boundary": (
            "Final-only source pack for one frozen current-lineage run. VCTK is English read speech, "
            "not Russian or natural whisper. Device/rig disjointness is unverified. Historical exposure "
            "outside the audited manifests and original pretrained-model exposure remain unknown. "
            "After final results are opened, do not tune thresholds, model, checkpoint, or corpus on them."
        ),
    }
    return plan


def verify_frozen_plan(plan_path: Path, approved_sha: str, output: Path) -> dict[str, Any]:
    actual_sha = sha256_file(plan_path)
    if actual_sha != approved_sha.lower():
        raise ValueError(f"Plan SHA-256 mismatch: expected {approved_sha}, got {actual_sha}")
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    if plan.get("schema") != "smartnet-final-click-veto-holdout-plan-v1" or plan.get("status") != "frozen":
        raise ValueError("Unsupported or unfrozen plan")
    if plan.get("audioGenerated") is not False:
        raise ValueError("Plan does not describe an ungenerated pack")
    if Path(plan.get("outputDirectory", "")).resolve() != output.resolve():
        raise ValueError("Plan output directory does not match generation output")
    if plan.get("scriptSha256") != sha256_file(SCRIPT_PATH):
        raise ValueError("Builder changed after the plan was frozen; create and review a new plan")
    for name, digest in plan.get("helperSha256", {}).items():
        if sha256_file(SCRIPT_PATH.with_name(name)) != digest:
            raise ValueError(f"Helper changed after the plan was frozen: {name}")
    freeze = plan.get("runnerFreeze", {})
    for key, path_key in (
        ("runnerSha256", "runner"),
        ("auxiliaryAuditSha256", "auxiliaryAudit"),
        ("vetoPolicySha256", "vetoPolicy"),
    ):
        if sha256_file(Path(freeze[path_key])) != freeze[key]:
            raise ValueError(f"Runner dependency changed after the plan was frozen: {path_key}")
    if plan.get("sourceAudit", {}).get("sourceDisjointWithinAuditedScope") is not True:
        raise ValueError("Plan does not contain a passing source audit")
    validate_scene_matrix(
        plan["scenes"],
        [source for source in plan["sources"] if source["kind"] == "speech"],
        [source for source in plan["sources"] if source["kind"] == "noise"],
    )
    return plan


def load_frozen_sources(plan: dict[str, Any]) -> tuple[dict[str, np.ndarray], dict[str, dict[str, Any]]]:
    waveforms: dict[str, np.ndarray] = {}
    rows: dict[str, dict[str, Any]] = {}
    for source in plan["sources"]:
        path = Path(source["path"])
        if sha256_file(path) != source["sha256"]:
            raise ValueError(f"Source changed after freeze: {path}")
        samples, info = read_audio(path)
        if info["frames"] != source["frames"] or info["sampleRate"] != RATE or info["channels"] != 1:
            raise ValueError(f"Source metadata changed after freeze: {path}")
        if source["kind"] == "speech":
            activity = speech_activity(samples)
            for key, value in activity.items():
                if source[key] != value:
                    raise ValueError(f"Speech analysis changed after freeze: {path}")
        else:
            for stem in source["eventStems"]:
                start, end = stem["sourceStartSample"], stem["sourceEndSample"]
                if pcm_sha256(samples[start:end]) != stem["pcmSha256"]:
                    raise ValueError(f"Event stem changed after freeze: {path} {stem['stemId']}")
        waveforms[source["sourceId"]] = samples
        rows[source["sourceId"]] = source
    return waveforms, rows


def generate_corpus(plan: dict[str, Any], output: Path, plan_path: Path, plan_sha: str) -> dict[str, Any]:
    forbidden = [output / "corpus.json", *output.glob("*-input.wav"), *output.glob("*-clean.wav")]
    if any(path.exists() for path in forbidden):
        raise ValueError("Refusing to overwrite an existing corpus or WAV; use a fresh output directory")
    waveforms, source_rows = load_frozen_sources(plan)
    staging = output / f".build-{uuid.uuid4().hex}"
    staging.mkdir(parents=True, exist_ok=False)
    corpus_scenes: list[dict[str, Any]] = []
    try:
        for planned_scene in plan["scenes"]:
            scene = copy.deepcopy(planned_scene)
            speech_source = source_rows[scene["speechSourceId"]]
            speech = waveforms[scene["speechSourceId"]]
            clean = np.zeros(SCENE_FRAMES, dtype=np.float64)
            start = scene["prefixSamples"] + scene["speechOffsetSample"]
            end = start + len(speech)
            if end > SCENE_FRAMES:
                raise ValueError(f"Speech exceeds scene: {scene['name']}")
            clean[start:end] = speech * scene["speechGain"]
            noise = np.zeros(SCENE_FRAMES, dtype=np.float64)
            actual_events: list[dict[str, Any]] = []
            for event in scene["eventPositions"]:
                mouse = source_rows[event["mouseSourceId"]]
                stem = next(stem for stem in mouse["eventStems"] if stem["stemId"] == event["stemId"])
                recorded = waveforms[event["mouseSourceId"]][
                    stem["sourceStartSample"] : stem["sourceEndSample"]
                ]
                normalized = recorded * (event["requestedNoisePeak"] / stem["stemPeak"])
                destination = event["destinationStartSample"]
                noise[destination : destination + len(normalized)] += normalized
                actual_event = copy.deepcopy(event)
                actual_event["actualNoisePeak"] = float(np.max(np.abs(normalized)))
                actual_event["actualNoisePeakDbfs"] = dbfs(actual_event["actualNoisePeak"])
                actual_event["actualEventRmsDbfs"] = dbfs(rms(normalized))
                actual_events.append(actual_event)
            mixture = clean + noise
            if not np.isfinite(mixture).all() or float(np.max(np.abs(mixture))) > INPUT_PEAK_CAP:
                raise ValueError(f"Non-finite or over-cap mixture: {scene['name']}")
            input_name = f"{scene['name']}-input.wav"
            clean_name = f"{scene['name']}-clean.wav"
            input_path = staging / input_name
            clean_path = staging / clean_name
            sf.write(input_path, mixture.astype(np.float32), RATE, subtype="FLOAT")
            sf.write(clean_path, clean.astype(np.float32), RATE, subtype="FLOAT")
            input_info = sf.info(input_path)
            clean_info = sf.info(clean_path)
            if (
                input_info.samplerate != RATE
                or clean_info.samplerate != RATE
                or input_info.channels != 1
                or clean_info.channels != 1
                or input_info.frames != SCENE_FRAMES
                or clean_info.frames != SCENE_FRAMES
                or input_info.subtype != "FLOAT"
                or clean_info.subtype != "FLOAT"
            ):
                raise ValueError(f"Invalid generated WAV contract: {scene['name']}")
            actual_speech_rms = rms(clean)
            actual_noise_peak = float(np.max(np.abs(noise)))
            scene["eventPositions"] = actual_events
            scene["actualSpeechRmsDbfs"] = dbfs(actual_speech_rms)
            scene["speechRmsDbfs"] = scene["actualSpeechRmsDbfs"]
            active_speech = speech[
                speech_source["activeStartSample"] : speech_source["activeEndSample"]
            ] * scene["speechGain"]
            scene["actualActiveSpeechRmsDbfs"] = dbfs(rms(active_speech))
            scene["noisePeak"] = actual_noise_peak
            scene["noisePeakDbfs"] = dbfs(actual_noise_peak) if actual_noise_peak else None
            scene["snrDb"] = (
                scene["actualSpeechRmsDbfs"] - dbfs(rms(noise)) if actual_noise_peak else None
            )
            scene["inputPeak"] = float(np.max(np.abs(mixture)))
            scene["cleanPeak"] = float(np.max(np.abs(clean)))
            scene["input"] = input_name
            scene["clean"] = clean_name
            scene["inputSha256"] = sha256_file(input_path)
            scene["cleanSha256"] = sha256_file(clean_path)
            scene["wavSubtype"] = "FLOAT32"
            corpus_scenes.append(scene)
        corpus = {
            "schema": "smartnet-transient-veto-final-holdout-v1",
            "seed": plan["seed"],
            "sampleRate": RATE,
            "durationSeconds": DURATION_SECONDS,
            "sceneFrames": SCENE_FRAMES,
            "plan": str(plan_path.resolve()),
            "planSha256": plan_sha,
            "sourceAuditStatus": plan["sourceAudit"]["status"],
            "deviceRigDisjoint": plan["sourceAudit"]["deviceRigDisjoint"],
            "boundary": plan["boundary"],
            "sceneMatrix": scene_summary(corpus_scenes),
            "scenes": corpus_scenes,
        }
        atomic_json(staging / "corpus.json", corpus)
        # Publish audio first and corpus last, so corpus.json never points at a partial pack.
        for path in sorted(staging.iterdir(), key=lambda item: (item.name == "corpus.json", item.name)):
            os.replace(path, output / path.name)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return corpus


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("output", type=Path, help="Fresh corpus/plan directory")
    parser.add_argument("--plan-only", action="store_true", help="Freeze plan JSON without creating audio")
    parser.add_argument("--plan", type=Path, help="Frozen plan path (default: OUTPUT/plan-before-generation.json)")
    parser.add_argument(
        "--approve-plan-sha256",
        help="Required for generation: exact SHA-256 of the manually reviewed plan file",
    )
    parser.add_argument("--seed", type=int, default=SEED, help=argparse.SUPPRESS)
    parser.add_argument("--vctk-root", type=Path, default=DEFAULT_VCTK_ROOT)
    parser.add_argument("--mouse-root", type=Path, default=DEFAULT_MOUSE_ROOT)
    parser.add_argument(
        "--manifest",
        action="append",
        type=Path,
        default=[],
        help="Additional known training/eval manifest to audit (repeatable)",
    )
    args = parser.parse_args(argv)
    if args.seed != SEED:
        parser.error("The final holdout seed is frozen; use a new reviewed protocol to change it")
    args.output = args.output.resolve()
    args.plan = (args.plan or args.output / "plan-before-generation.json").resolve()
    if args.plan_only and args.approve_plan_sha256:
        parser.error("--approve-plan-sha256 is only for generation, not --plan-only")
    if not args.plan_only and not args.approve_plan_sha256:
        parser.error("Generation requires --approve-plan-sha256 after manual plan review")
    return args


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    if args.plan_only:
        if args.output.exists() and any(args.output.iterdir()):
            raise ValueError("--plan-only requires a new empty output directory")
        if args.plan.exists():
            raise ValueError(f"Refusing to overwrite frozen plan: {args.plan}")
        plan = build_plan(args.output, args.vctk_root.resolve(), args.mouse_root.resolve(), args.manifest)
        atomic_json(args.plan, plan)
        if list(args.output.glob("*.wav")) or (args.output / "corpus.json").exists():
            raise RuntimeError("Plan-only unexpectedly created audio")
        print(
            json.dumps(
                {
                    "mode": "plan-only",
                    "plan": str(args.plan),
                    "planSha256": sha256_file(args.plan),
                    "seed": plan["seed"],
                    "sceneCount": len(plan["scenes"]),
                    "sceneMatrix": plan["sceneMatrix"],
                    "sources": [
                        {
                            "sourceId": source["sourceId"],
                            "kind": source["kind"],
                            "path": source["path"],
                            "sha256": source["sha256"],
                            **(
                                {"speaker": source["speakerGroup"], "microphone": source["microphone"]}
                                if source["kind"] == "speech"
                                else {
                                    "canonicalFamily": source["canonicalFamily"],
                                    "eventStemOffsets": [
                                        [stem["sourceOffsetSample"], stem["sourceEndSample"]]
                                        for stem in source["eventStems"]
                                    ],
                                }
                            ),
                        }
                        for source in plan["sources"]
                    ],
                    "sourceAudit": {
                        "status": plan["sourceAudit"]["status"],
                        "sourceDisjointWithinAuditedScope": plan["sourceAudit"]["sourceDisjointWithinAuditedScope"],
                        "globalHistoricalAbsenceVerified": plan["sourceAudit"]["globalHistoricalAbsenceVerified"],
                        "historyReviewed": plan["sourceAudit"]["historyReviewed"],
                        "historicalSpeakerReferenceCount": plan["sourceAudit"]["historicalSpeakerReferenceCount"],
                        "manifestRoleCounts": plan["sourceAudit"]["manifestRoleCounts"],
                        "manifestGapCount": len(plan["sourceAudit"]["manifestGaps"]),
                        "deviceRigDisjoint": plan["sourceAudit"]["deviceRigDisjoint"],
                    },
                    "audioGenerated": False,
                },
                indent=2,
                ensure_ascii=False,
            )
        )
        return

    plan = verify_frozen_plan(args.plan, args.approve_plan_sha256, args.output)
    if not args.output.exists():
        args.output.mkdir(parents=True)
    corpus = generate_corpus(plan, args.output, args.plan, args.approve_plan_sha256.lower())
    print(
        json.dumps(
            {
                "mode": "generation",
                "corpus": str(args.output / "corpus.json"),
                "corpusSha256": sha256_file(args.output / "corpus.json"),
                "planSha256": args.approve_plan_sha256.lower(),
                "scenes": len(corpus["scenes"]),
                "clickEvents": corpus["sceneMatrix"]["clickEvents"],
                "audioGenerated": True,
                "modelInferenceRun": False,
                "finalResultsOpened": False,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, StopIteration) as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1)
