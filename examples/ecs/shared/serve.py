"""Serve the benchmark assets with isolation headers for finer browser timers."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

root = Path(__file__).resolve().parents[3]
page = '/examples/ecs/shared/'
assets = {
  '/entity.js', '/entity.wgsl', '/entity.wasm', '/entity.wat', '/entity.luau',
  '/index.html', '/test.js', '/layout.wasm',
  *('/examples/ecs/' + name for name in (
    'bench.js', 'check.js', 'ecs.wasm', 'flow.wgsl', 'gpu.js',
    'index.html', 'main.js')),
  '/ecs-contract.js',
  *(page + name for name in (
    'index.html', 'main.js', 'profile.js', 'world.wasm', 'world.luaua',
    'logic.html', 'logic.js', 'update-jit.js', 'logic.luaua', 'entity.luaua', 'table-pack.wasm', 'build/logic/logic.js', 'build/logic/logic.wasm',
    'build/web/runtime.js', 'build/web/runtime.wasm',
    'build/local/runtime.js', 'build/local/runtime.wasm',
    'build/view/runtime.js', 'build/view/runtime.wasm',
    'build/patched/runtime.js', 'build/patched/runtime.wasm'))
}
types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript',
         '.wasm': 'application/wasm'}


class Handler(BaseHTTPRequestHandler):
  def do_GET(self):
    url = urlsplit(self.path)
    path = url.path
    if path == '/':
      self.send_response(302)
      self.send_header('Location', page + ('?' + url.query if url.query else ''))
      self.end_headers()
      return
    if path.endswith('/'):
      path += 'index.html'
    file = root / path[1:]
    if path not in assets or not file.is_file():
      self.send_error(404)
      return
    data = file.read_bytes()
    self.send_response(200)
    self.send_header('Content-Type', types.get(file.suffix, 'text/plain'))
    self.send_header('Content-Length', str(len(data)))
    self.send_header('Cache-Control', 'no-store')
    self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
    self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
    self.end_headers()
    self.wfile.write(data)


if __name__ == '__main__':
  with ThreadingHTTPServer(('localhost', 8769), Handler) as server:
    print('Open http://localhost:8769/ in a WebGPU browser.', flush=True)
    try:
      server.serve_forever()
    except KeyboardInterrupt:
      pass
