"""Anonymous, session-scoped speaker matching. Audio and embeddings stay in memory.

Resemblyzer's overlapping voice embeddings are aligned to Whisper word timestamps.
Labels are estimates, not identities; insufficient or ambiguous audio is left unknown.
"""
import logging
import os
import re
import subprocess
import threading
import time
from collections import OrderedDict

import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.spatial.distance import pdist

logger = logging.getLogger(__name__)

# Hardening for decoding untrusted uploads: only local file/pipe I/O and only
# plain audio/video container demuxers (blocks HLS/concat playlists that could
# make ffmpeg read other local files or fetch URLs).
FFMPEG_INPUT_HARDENING = [
    "-protocol_whitelist", "file,pipe",
    "-format_whitelist", "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,wav,mp3,flac,aac,caf",
]
SAMPLE_RATE = 16000


class SpeakerSession:
    def __init__(self):
        self.profiles = []
        self.updated = time.monotonic()

    def match(self, embedding):
        vector = np.asarray(embedding, dtype=np.float32)
        norm = np.linalg.norm(vector)
        if not np.isfinite(norm) or norm < 1e-6:
            return None
        vector = vector / norm
        scores = np.array([float(vector @ profile) for profile in self.profiles])
        if not len(scores) or scores.max() < 0.65:
            if len(self.profiles) >= 8:
                return None
            self.profiles.append(vector)
            return f"speaker_{len(self.profiles)}"
        best = int(scores.argmax())
        if len(scores) > 1 and scores[best] - np.partition(scores, -2)[-2] < 0.04:
            return None
        if scores[best] < 0.72:
            return None
        # Only clear matches update the reference, limiting drift at speaker changes.
        if scores[best] >= 0.8:
            mean = self.profiles[best] * 0.95 + vector * 0.05
            self.profiles[best] = mean / np.linalg.norm(mean)
        return f"speaker_{best + 1}"


class VoiceProfileSession:
    """Calibrated session speaker store for zero-centered WeSpeaker ResNet34-LM embeddings."""

    def __init__(self):
        self.profiles = []
        self.updated = time.monotonic()

    def match(self, embedding, duration=2.0):
        vector = np.asarray(embedding, dtype=np.float32)
        norm = np.linalg.norm(vector)
        if not np.isfinite(norm) or norm < 1e-6 or duration < 0.30:
            return None
        vector = vector / norm
        if not self.profiles:
            self.profiles.append(vector)
            return "speaker_1"

        scores = np.array([float(vector @ profile) for profile in self.profiles])
        best = int(scores.argmax())
        best_score = float(scores[best])
        second_best = float(np.partition(scores, -2)[-2]) if len(scores) > 1 else -1.0

        if duration >= 1.35:
            # Require a stronger acoustic departure before spawning a 2nd speaker in noisy rooms
            new_speaker_threshold = 0.35 if len(self.profiles) == 1 else 0.47
            if best_score < new_speaker_threshold:
                if len(self.profiles) >= 8:
                    return f"speaker_{best + 1}" if best_score >= 0.35 else None
                self.profiles.append(vector)
                return f"speaker_{len(self.profiles)}"
            if best_score >= 0.60 and duration >= 1.8:
                mean = self.profiles[best] * 0.88 + vector * 0.12
                self.profiles[best] = mean / (np.linalg.norm(mean) + 1e-8)
            return f"speaker_{best + 1}"

        # Short utterance (0.30s - 1.35s)
        if best_score >= 0.38 and (len(scores) == 1 or best_score - second_best >= 0.05):
            return f"speaker_{best + 1}"
        if best_score < 0.30 and duration >= 0.80 and len(self.profiles) < 8:
            self.profiles.append(vector)
            return f"speaker_{len(self.profiles)}"
        if len(self.profiles) == 1 and best_score >= 0.32:
            return "speaker_1"
        return f"speaker_{best + 1}" if best_score >= 0.35 else None


def _is_english_language(language=None):
    raw = str(language or "").strip().lower().replace("_", "-")
    return raw == "en" or raw == "english" or raw.startswith("en-")


def speaker_label(speaker, language="es-ES"):
    if _is_english_language(language):
        return f"Speaker {speaker.split('_')[-1]}" if speaker else "Unidentified voice"
    return f"Persona {speaker.split('_')[-1]}" if speaker else "Voz sin identificar"


def align_words(words, windows, language="es-ES"):
    turns = []
    for word in words:
        text = (word.get("word") or word.get("text") or "").strip()
        if not text:
            continue
        start, end = float(word.get("start", 0)), float(word.get("end", 0))
        midpoint = (start + end) / 2
        candidates = [window for window in windows if window[0] <= midpoint <= window[1]]
        closest = min(candidates, key=lambda window: abs((window[0] + window[1]) / 2 - midpoint)) if candidates else None
        speaker = closest[2] if closest else None
        if turns and turns[-1]["speaker"] == speaker and start - turns[-1]["end"] < 1.5:
            turns[-1]["text"] += " " + text
            turns[-1]["end"] = end
        else:
            turns.append({"speaker": speaker, "speaker_label": speaker_label(speaker, language),
                          "text": text, "start": start, "end": end})
    return turns


def label_windows(session, embeddings, spans, words, sample_count):
    """Pool similar windows before matching: one phonetic change is not a new person."""
    windows = []
    eligible = []
    for index, span in enumerate(spans):
        start = span.start / SAMPLE_RATE
        end = min(span.stop, sample_count) / SAMPLE_RATE
        speech = sum(max(0, min(end, float(word['end'])) - max(start, float(word['start']))) for word in words)
        windows.append([start, end, None])
        if speech >= 0.65:
            eligible.append(index)
    if len(eligible) < 2:
        return windows
    vectors = np.asarray([embeddings[index] for index in eligible])
    distances = np.clip(pdist(vectors, metric='cosine'), 0, 2)
    clusters = fcluster(linkage(distances, method='average'), t=0.35, criterion='distance')
    # Cluster ids themselves are arbitrary; create session labels chronologically.
    for cluster in dict.fromkeys(clusters):
        members = [eligible[i] for i, value in enumerate(clusters) if value == cluster]
        if len(members) < 2:
            continue
        embedding = np.mean([embeddings[index] for index in members], axis=0)
        speaker = session.match(embedding)
        for index in members:
            windows[index][2] = speaker
    return windows


_CLAUSE_GRACIAS_WORDS = {
    "gracias", "muchas", "muchisimas", "muchísimas", "mil", "tantas", "infinitas",
    "de", "verdad", "todo", "todos", "todas", "corazon", "corazón", "antemano",
    "a", "usted", "ustedes", "ti", "vosotros", "vosotras",
    "nuevo", "otra", "vez", "igualmente", "totales",
    "si", "sí", "ok", "okay", "vale", "muy", "ya", "nada",
    "ah", "ay", "eh", "oh", "uy", "bueno", "pues", "hola",
    "un", "millon", "millón", "por",
    "escuchar", "escucharnos", "acompañarnos", "acompanarnos",
    "su", "atencion", "atención", "amigos", "amigas",
    "y", "hasta", "luego", "pronto", "la", "proxima", "próxima",
    "nos", "vemos", "adios", "adiós", "chau", "chao",
}


def _is_hallucinated_clause(text: str) -> bool:
    norm = re.sub(r"[^\w\sáéíóúüñ]", "", (text or "").lower()).strip()
    norm = re.sub(r"\s+", " ", norm)
    if not norm:
        return True
    words = norm.split()
    if len(words) >= 4 and len(set(words)) == 1:
        return True
    if any(
        s in norm
        for s in (
            "gracias por ver",
            "muchas gracias por ver",
            "subtitulos por",
            "subtítulos por",
            "subtitulos realizados",
            "subtítulos realizados",
            "subtitulado por",
            "amara org",
            "amara.org",
            "suscribete al canal",
            "suscríbete al canal",
            "no olvides suscribirte",
            "thanks for watching",
            "thank you for watching",
        )
    ):
        return True
    return False


def _extract_clauses(transcription, total_duration):
    """Group word/segment timestamps into natural conversational clauses."""
    words = transcription.get("words") or [
        word for segment in transcription.get("segments", []) for word in (segment.get("words") or [])
    ]
    clean_words = []
    for w in words:
        txt = (w.get("word") or w.get("text") or "").strip()
        if not txt:
            continue
        start = max(0.0, float(w.get("start", 0.0)))
        end = max(start + 0.05, float(w.get("end", start + 0.1)))
        clean_words.append({"text": txt, "start": start, "end": end})

    if not clean_words:
        segments = transcription.get("segments") or []
        clauses = []
        for seg in segments:
            txt = (seg.get("text") or "").strip()
            if txt and not _is_hallucinated_clause(txt):
                s = max(0.0, float(seg.get("start", 0.0)))
                e = min(total_duration, max(s + 0.2, float(seg.get("end", total_duration))))
                clauses.append({"text": txt, "start": s, "end": e})
        if clauses:
            return clauses
        full_text = (transcription.get("text") or "").strip()
        return [{"text": full_text, "start": 0.0, "end": total_duration}] if full_text and not _is_hallucinated_clause(full_text) else []

    clauses = []
    cur_words = [clean_words[0]]
    for prev_w, cur_w in zip(clean_words, clean_words[1:]):
        gap = cur_w["start"] - prev_w["end"]
        cur_dur = prev_w["end"] - cur_words[0]["start"]
        ends_sentence = prev_w["text"].endswith((".", "?", "!", "…", "?!", "!?"))
        if (gap >= 0.35 and cur_dur >= 0.70) or (ends_sentence and gap >= 0.14 and cur_dur >= 0.90):
            clause_text = " ".join(w["text"] for w in cur_words)
            if not _is_hallucinated_clause(clause_text):
                clauses.append({
                    "text": clause_text,
                    "start": cur_words[0]["start"],
                    "end": cur_words[-1]["end"],
                })
            cur_words = [cur_w]
        else:
            cur_words.append(cur_w)

    if cur_words:
        clause_text = " ".join(w["text"] for w in cur_words)
        if not _is_hallucinated_clause(clause_text):
            clauses.append({
                "text": clause_text,
                "start": cur_words[0]["start"],
                "end": cur_words[-1]["end"],
            })
    return clauses


def _pool_embeddings(emb1, dur1, emb2, dur2):
    """Duration-weighted L2-normalized pooling of two speaker embeddings."""
    if emb1 is None:
        return emb2
    if emb2 is None:
        return emb1
    w1 = max(0.15, float(dur1))
    w2 = max(0.15, float(dur2))
    pooled = emb1 * w1 + emb2 * w2
    norm = float(np.linalg.norm(pooled))
    return (pooled / norm).astype(np.float32) if norm > 1e-6 else emb1


class Diarizer:
    def __init__(self):
        self.ort_session = None
        self.encoder = None
        self.sessions = OrderedDict()
        self.lock = threading.Lock()
        self._model_lock = threading.Lock()

    def _ensure_model(self):
        if self.ort_session is not None:
            return
        with self._model_lock:
            if self.ort_session is not None:
                return
            try:
                import torch
                import torchaudio
                import onnxruntime as ort
                from huggingface_hub import hf_hub_download
                onnx_path = hf_hub_download(
                    repo_id="Wespeaker/wespeaker-voxceleb-resnet34-LM",
                    filename="voxceleb_resnet34_LM.onnx",
                )
                sess_opts = ort.SessionOptions()
                sess_opts.intra_op_num_threads = 2
                sess_opts.inter_op_num_threads = 1
                session = ort.InferenceSession(
                    onnx_path, sess_options=sess_opts, providers=["CPUExecutionProvider"]
                )
                dummy = torch.zeros((1, SAMPLE_RATE), dtype=torch.float32)
                fbank = torchaudio.compliance.kaldi.fbank(
                    dummy, num_mel_bins=80, frame_length=25, frame_shift=10,
                    sample_frequency=SAMPLE_RATE, window_type="hamming",
                    use_energy=False, dither=0.0,
                )
                session.run(None, {"feats": fbank.unsqueeze(0).numpy()})
                self.ort_session = session
                logger.info("Loaded and warmed up WeSpeaker ResNet34-LM ONNX speaker encoder")
            except Exception as e:
                logger.warning("Could not load WeSpeaker ONNX encoder: %s", e)
                self.ort_session = False

    def preload(self):
        self._ensure_model()

    def _embed_slice(self, wav_slice):
        if len(wav_slice) < int(SAMPLE_RATE * 0.20):
            return None
        min_samples = int(SAMPLE_RATE * 0.80)
        if len(wav_slice) < min_samples:
            repeats = int(np.ceil(min_samples / max(len(wav_slice), 1)))
            wav_slice = np.tile(wav_slice, repeats)[:min_samples]
        peak = float(np.max(np.abs(wav_slice)))
        if peak < 1e-5:
            return None
        wav_norm = (wav_slice / peak * 0.9).astype(np.float32)

        self._ensure_model()
        if not self.ort_session:
            return None

        import torch
        import torchaudio
        tensor_wav = torch.from_numpy(wav_norm).unsqueeze(0) * 32768.0
        fbank = torchaudio.compliance.kaldi.fbank(
            tensor_wav,
            num_mel_bins=80,
            frame_length=25,
            frame_shift=10,
            sample_frequency=SAMPLE_RATE,
            window_type="hamming",
            use_energy=False,
            dither=0.0,
        )
        fbank = fbank - fbank.mean(dim=0, keepdim=True)
        emb = self.ort_session.run(None, {"feats": fbank.unsqueeze(0).numpy()})[0][0]
        norm = float(np.linalg.norm(emb))
        return (emb / norm).astype(np.float32) if norm > 1e-6 else None

    def _slice_audio(self, wav, start_sec, end_sec):
        s_idx = max(0, int((start_sec - 0.05) * SAMPLE_RATE))
        e_idx = min(len(wav), int((end_sec + 0.08) * SAMPLE_RATE))
        if e_idx - s_idx < int(SAMPLE_RATE * 0.25):
            mid = (s_idx + e_idx) // 2
            half = int(SAMPLE_RATE * 0.25)
            s_idx = max(0, mid - half)
            e_idx = min(len(wav), mid + half)
        return wav[s_idx:e_idx]

    def annotate(self, path, transcription, session_id, wav=None, language="es-ES"):
        text = (transcription.get("text") or "").strip()
        fallback = [{"speaker": None, "speaker_label": speaker_label(None, language), "text": text}] if text else []
        if not text:
            return {"turns": [], "diarization": "unknown"}
        if not session_id:
            return {"turns": fallback, "diarization": "unavailable"}
        try:
            if wav is not None and isinstance(wav, np.ndarray) and wav.size > 0:
                wav = np.asarray(wav, dtype=np.float32)[: SAMPLE_RATE * 900]
            else:
                decoded = subprocess.run(
                    ["ffmpeg", "-nostdin", "-v", "error", *FFMPEG_INPUT_HARDENING, "-i", str(path), "-t", "900", "-f", "f32le",
                     "-ac", "1", "-ar", str(SAMPLE_RATE), "pipe:1"],
                    capture_output=True, check=True, timeout=60,
                )
                wav = np.frombuffer(decoded.stdout, dtype=np.float32).copy()
            total_duration = len(wav) / SAMPLE_RATE
            if total_duration < 0.35 or np.max(np.abs(wav)) < 1e-5:
                return {"turns": fallback, "diarization": "unknown"}

            clauses = _extract_clauses(transcription, total_duration)
            if not clauses:
                return {"turns": fallback, "diarization": "unknown"}

            # Embed and merge clauses outside the global session lock so ONNX compute runs concurrently
            for c in clauses:
                c["dur"] = max(0.2, c["end"] - c["start"])
                c["emb"] = self._embed_slice(self._slice_audio(wav, c["start"], c["end"]))

            # Pass 1: Absorb short clauses (< 1.6s) into their best acoustic neighbor if compatible
            i = 0
            while i < len(clauses) and len(clauses) > 1:
                c = clauses[i]
                if c["dur"] < 1.60 and c["emb"] is not None:
                    left_sim = (
                        float(c["emb"] @ clauses[i - 1]["emb"])
                        if i > 0 and clauses[i - 1]["emb"] is not None else -1.0
                    )
                    right_sim = (
                        float(c["emb"] @ clauses[i + 1]["emb"])
                        if i + 1 < len(clauses) and clauses[i + 1]["emb"] is not None else -1.0
                    )
                    if max(left_sim, right_sim) >= 0.25:
                        if right_sim >= left_sim and i + 1 < len(clauses):
                            target = clauses[i + 1]
                            old_dur = target["dur"]
                            target["text"] = f"{c['text']} {target['text']}".strip()
                            target["start"] = c["start"]
                            target["dur"] = target["end"] - target["start"]
                            target["emb"] = _pool_embeddings(c["emb"], c["dur"], target["emb"], old_dur)
                            clauses.pop(i)
                            continue
                        elif i > 0:
                            target = clauses[i - 1]
                            old_dur = target["dur"]
                            target["text"] = f"{target['text']} {c['text']}".strip()
                            target["end"] = c["end"]
                            target["dur"] = target["end"] - target["start"]
                            target["emb"] = _pool_embeddings(target["emb"], old_dur, c["emb"], c["dur"])
                            clauses.pop(i)
                            continue
                i += 1

            # Pass 2: Merge adjacent clauses with strong speaker similarity (>= 0.45)
            i = 0
            while i + 1 < len(clauses):
                c1, c2 = clauses[i], clauses[i + 1]
                if c1["emb"] is not None and c2["emb"] is not None and float(c1["emb"] @ c2["emb"]) >= 0.45:
                    old_dur = c1["dur"]
                    c1["text"] = f"{c1['text']} {c2['text']}".strip()
                    c1["end"] = c2["end"]
                    c1["dur"] = c1["end"] - c1["start"]
                    c1["emb"] = _pool_embeddings(c1["emb"], old_dur, c2["emb"], c2["dur"])
                    clauses.pop(i + 1)
                else:
                    i += 1

            fallback_whole_emb = None
            if len(clauses) == 1 and clauses[0]["emb"] is None:
                fallback_whole_emb = self._embed_slice(wav)

            with self.lock:
                now = time.monotonic()
                for key in list(self.sessions):
                    if now - self.sessions[key].updated > 1800:
                        del self.sessions[key]
                session = self.sessions.setdefault(session_id, VoiceProfileSession())
                session.updated = now
                self.sessions.move_to_end(session_id)
                while len(self.sessions) > 100:
                    self.sessions.popitem(last=False)

                # Pass 3: Match each merged clause against session speaker profiles
                turns = []
                for c in clauses:
                    emb = c["emb"] if c["emb"] is not None else fallback_whole_emb
                    speaker = session.match(emb, duration=max(c["dur"], total_duration if len(clauses) == 1 else c["dur"])) if emb is not None else None
                    if turns and turns[-1]["speaker"] == speaker:
                        turns[-1]["text"] = f"{turns[-1]['text']} {c['text']}".strip()
                        turns[-1]["end"] = c["end"]
                    else:
                        turns.append({
                            "speaker": speaker,
                            "speaker_label": speaker_label(speaker, language),
                            "text": c["text"],
                            "start": round(c["start"], 2),
                            "end": round(c["end"], 2),
                        })

            return {"turns": turns or fallback, "diarization": "estimated"}
        except Exception:
            logger.exception("Speaker matching unavailable; keeping transcription without speaker labels")
            return {"turns": fallback, "diarization": "unavailable"}


diarizer = Diarizer()

