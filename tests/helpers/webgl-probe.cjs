// TEMPORARY (#341 diagnostics, removed before merge): what a fresh canvas
// gets from getContext in this page, the way Pixi's isWebGLSupported() asks
// for it (webgl, stencil, failIfMajorPerformanceCaveat false), and webgl2.
// A refused context carries Firefox's reason in the creation error event's
// statusMessage, e.g. "WebglAllowWindowsNativeGl:false restricts context
// creation on this system." when the parent's blocklist closed native GL.

const PROBE_WEBGL = () => {
  const attempt = (kind, attributes) => {
    const canvas = document.createElement('canvas');
    const messages = [];
    canvas.addEventListener('webglcontextcreationerror', (event) => messages.push(event.statusMessage));
    let gl = null;
    let error = null;
    try {
      gl = canvas.getContext(kind, attributes);
    } catch (thrown) {
      error = String(thrown);
    }
    const result = { kind, ok: gl !== null, messages, error };
    if (gl) {
      result.lost = gl.isContextLost();
      result.stencil = gl.getContextAttributes()?.stencil ?? null;
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      result.renderer = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    return result;
  };
  return [attempt('webgl', { stencil: true, failIfMajorPerformanceCaveat: false }), attempt('webgl2', {})];
};

module.exports = { PROBE_WEBGL };
