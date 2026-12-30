# The ear that knows one thing: its name (lib/nameear.js). A keyword spotter (sherpa-onnx, a 3.3M model) - 1.8% of one core
# while someone talks (measured 2026-12-30), where writing every sentence out to look for the name would keep a core busy.
#   name_worker.py setup <folder>   the model fetched and checked -> {"ok": true}
#   name_worker.py serve <folder>   one JSON a line: {"id", "wav": base64} -> {"id", "ok", "at": seconds | null}
# Sound comes over the pipe: nothing said in the room is written to the disk.
import base64, hashlib, io, json, os, sys, tarfile, urllib.request, wave

NAME = 'sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01'
URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/' + NAME + '.tar.bz2'
SHA = 'b2f7c89690dc8ce4c6ed6afeab7cd800c36ad1421fb6b6302b4a4b194cf7f35f'
E12 = '-epoch-12-avg-2-chunk-16-left-64'
FILES = {'encoder.onnx': 'encoder' + E12 + '.int8.onnx', 'decoder.onnx': 'decoder' + E12 + '.onnx', 'joiner.onnx': 'joiner' + E12 + '.int8.onnx', 'tokens.txt': 'tokens.txt'}
KEYWORDS = 'h ēi x iǎo m ì sh ū @hey\n'   # (with the 嘿 only: talk about it does not wake it)


def say(o):
    sys.stdout.write(json.dumps(o) + '\n')
    sys.stdout.flush()


def setup(folder):
    if all(os.path.exists(os.path.join(folder, f)) for f in FILES):
        return
    os.makedirs(folder, exist_ok=True)
    with urllib.request.urlopen(URL, timeout=60) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != SHA:
        raise ValueError('model file does not match')
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:bz2') as t:
        for name, inside in FILES.items():   # (only these, under names of ours)
            body = t.extractfile(NAME + '/' + inside).read()
            tmp = os.path.join(folder, name + '.part')
            with open(tmp, 'wb') as f:
                f.write(body)
            os.replace(tmp, os.path.join(folder, name))


def serve(folder):
    import numpy as np
    import sherpa_onnx
    kw = os.path.join(folder, 'keywords.txt')
    with open(kw, 'w', encoding='utf-8', newline='') as f:
        f.write(KEYWORDS)
    p = lambda n: os.path.join(folder, n)
    k = sherpa_onnx.KeywordSpotter(tokens=p('tokens.txt'), encoder=p('encoder.onnx'), decoder=p('decoder.onnx'), joiner=p('joiner.onnx'),
                                   num_threads=1, keywords_file=kw, keywords_score=1.0, keywords_threshold=0.25, provider='cpu')
    say({'ready': True})
    for line in sys.stdin:
        rid = None
        try:
            req = json.loads(line)
            rid = req.get('id')
            with wave.open(io.BytesIO(base64.b64decode(req['wav']))) as w:
                rate = w.getframerate()
                a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
            a = np.concatenate([a, np.zeros(rate, np.float32)])   # (the name at the very end: it is told a little after it)
            s, step, at = k.create_stream(), max(1, rate // 10), None
            for i in range(0, len(a), step):
                s.accept_waveform(rate, a[i:i + step])
                while k.is_ready(s):
                    k.decode_stream(s)
                    if k.get_result(s):
                        at = i / rate
                        break
                if at is not None:
                    break
            say({'id': rid, 'ok': True, 'at': at})
        except Exception as e:
            say({'id': rid, 'ok': False, 'error': str(e)[:300] or type(e).__name__})


if __name__ == '__main__':
    try:
        if sys.argv[1] == 'setup':
            setup(sys.argv[2])
            import sherpa_onnx  # noqa: F401
            say({'ok': True})
        else:
            serve(sys.argv[2])
    except Exception as e:
        say({'ready': False, 'ok': False, 'error': str(e)[:300] or type(e).__name__})
