# Trait provenance

Each definition records its authoring source, section, revision and SHA-256. Those historical references describe the material consulted during authoring. They may refer to libraries outside the starter distribution. They are neither local links nor runtime dependencies.

The [manifest](manifest.json) lists these historical sources separately from the hashes of the distributed files. The [catalog](catalog.json) summarizes 100 definitions. At runtime the loader validates the definitions and computes a separate digest over the sorted catalog entries, including the manifest.
