# Speech written out on this computer (the setting 「誰來聽」: 這台電腦的 Whisper) - faster-whisper, run by lib/whisper.js.
#
#   whisper_worker.py probe          -> one JSON line: {ok, version, cuda, models: [names downloaded here]} | {ok: false, error}
#   whisper_worker.py serve <json>   -> loads the model ({model, precision}); one JSON line {ready: true, device, compute, ms}
#                                       or {ready: false, error}; then for every line {id, path, prompt} on stdin one line
#                                       {id, ok, text, ms} | {id, ok: false, error}. Ends when stdin closes.
#
# Measured 2026-12-03 on an RTX 4060 (large-v3, a 7.9 s sentence of Chinese and English): float16 took +3.9 GB of the
# card's memory, int8_float16 +1.9 GB - the same words, ~1 s a sentence either way; on the CPU (int8) ~10 s a sentence.
# So int8 is the default, and the model is loaded only while in use (lib/whisper.js stops this process when idle - its
# memory is given back with it). The prompt starts 「以下是繁體中文的句子。」: without it the words came out in simplified
# characters; with the person's words after it, comma-separated, English terms came out right ("cron chip", not "Crown Chip").
import json, os, sys, time

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stdin.reconfigure(encoding='utf-8')
except Exception:
    pass

NO_SPEECH = 0.65
MODELS = ['large-v3', 'large-v3-turbo', 'medium', 'small']


def say(o):
    sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def cuda_count():
    try:
        import ctranslate2
        return int(ctranslate2.get_cuda_device_count())
    except Exception:
        return 0


def downloaded():
    # the models already here: faster-whisper's own names, looked for in the Hugging Face cache it downloads into
    try:
        from faster_whisper import utils
        repos = getattr(utils, '_MODELS', {})
    except Exception:
        repos = {}
    hub = os.environ.get('HF_HUB_CACHE') or os.path.join(os.environ.get('HF_HOME') or os.path.join(os.path.expanduser('~'), '.cache', 'huggingface'), 'hub')
    out = []
    for name in MODELS:
        repo = repos.get(name)
        if not repo:
            continue
        snap = os.path.join(hub, 'models--' + repo.replace('/', '--'), 'snapshots')
        try:
            if any(os.path.isfile(os.path.join(snap, d, 'model.bin')) for d in os.listdir(snap)):
                out.append(name)
        except Exception:
            pass
    return out


def probe():
    try:
        import faster_whisper
    except Exception as e:
        return say({'ok': False, 'error': 'faster-whisper 沒有裝（' + type(e).__name__ + '）'})
    say({'ok': True, 'version': getattr(faster_whisper, '__version__', ''), 'cuda': cuda_count(), 'models': downloaded(), 'python': sys.executable})


def serve(opts):
    model = opts.get('model') if opts.get('model') in MODELS else 'large-v3'
    precision = opts.get('precision') or 'int8'
    gpu = cuda_count() > 0 and precision != 'cpu'
    device, compute = ('cuda', 'float16' if precision == 'float16' else 'int8_float16') if gpu else ('cpu', 'int8')
    t0 = time.time()
    try:
        from faster_whisper import WhisperModel
        m = WhisperModel(model, device=device, compute_type=compute, local_files_only=model in downloaded())
    except Exception as e:
        return say({'ready': False, 'error': str(e)[:300] or type(e).__name__})
    say({'ready': True, 'model': model, 'device': device, 'compute': compute, 'ms': int((time.time() - t0) * 1000)})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get('id')
            t = time.time()
            segs, info = m.transcribe(req['path'], language='zh', initial_prompt=req.get('prompt') or None, vad_filter=True)
            # speech: nothing, when none of it is surely someone speaking (all of it or nothing: with a part left out,
            # 「好，先不要」 could become 「好」). Music alone is written out as 「詞曲 李宗盛」 (seen 2026-12-31) - and
            # told apart by its own no_speech_prob: 0.71-0.86 for music, 0.61 at most for
            # a voice over music, a short 「好」 too (small)
            segs = list(segs)
            if req.get('speech') and all(s.no_speech_prob >= NO_SPEECH for s in segs):
                segs = []
            text = ''.join(s.text for s in segs).strip()
            say({'id': rid, 'ok': True, 'text': text, 'ms': int((time.time() - t) * 1000)})
        except Exception as e:
            say({'id': rid, 'ok': False, 'error': str(e)[:300] or type(e).__name__})


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == 'probe':
        probe()
    elif len(sys.argv) > 2 and sys.argv[1] == 'serve':
        serve(json.loads(sys.argv[2]))
    else:
        say({'ok': False, 'error': 'usage: whisper_worker.py probe | serve <json>'})
