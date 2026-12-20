const { getActiveWeconqAuthRuntime } = require("./runtime");

// A private, read-only comparison for an action waiting on user confirmation.
// No token/context is returned to the page, and a failed check stays retired.
function captureWeconqSessionGuard(readRuntime = getActiveWeconqAuthRuntime) {
  function read() {
    try {
      const runtime = readRuntime();
      if (!runtime || typeof runtime.getSession !== "function") return null;
      const session = runtime.getSession();
      if (!session || typeof session !== "object") return null;
      return {
        runtime,
        store: runtime.sessionStore,
        generation:
          typeof runtime.getSessionGeneration === "function" ? runtime.getSessionGeneration() : 0,
        apiBaseUrl: String(session.apiBaseUrl || "").trim(),
        token: String(session.accessToken || "").trim(),
        principalId: String(session.principalId || "").trim(),
      };
    } catch (_error) {
      return null;
    }
  }
  let expected = read();
  return function isCurrent() {
    if (!expected) return false;
    const current = read();
    if (!current || Object.keys(expected).some((key) => expected[key] !== current[key])) {
      expected = null;
      return false;
    }
    return true;
  };
}

module.exports = { captureWeconqSessionGuard };
