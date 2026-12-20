# Storage public-object reader

This provider-owned seam opens one confirmed local object after a product has
made its own request-time authorization decision. It exposes a seekable stream,
canonical MIME, detected MIME, and size; it never exposes the stored object key
or filesystem path.

The PostgreSQL lookup rechecks confirmation and retention state, and excludes any
server-marked private evidence and Chaiquan library media before opening its
object. Private Schedule sources and account-export archives are also excluded.
Either presence of the library purpose or permanent-binding marker is
excluded, including false, null or malformed values and pin-only records. This
does not grant the dedicated publication reader any additional access.
It requires SELECT on
files.metadata as well as the existing lookup columns; caller authorization does
not turn a private evidence object into a public object. The local
reader rejects path traversal, symlink escape, non-regular objects, metadata
size drift, HTML, and SVG. The package has no dependency on Storage HTTP
handlers, central middleware, eventbus, cache, or Redis.
