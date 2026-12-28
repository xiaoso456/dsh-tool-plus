# Third-Party Notices

This project contains code adapted from the upstream project
[oh-my-pi](https://github.com/can1357/oh-my-pi).

Scope of ported upstream code:

- from **oh-my-pi** (MIT, notice below): the engine sources and tool prompts
  under `src/tools/omp/`, the bash runtime under `src/tools/bash/`, and the
  compaction rules and prompts under `src/compaction/`. Two modules of
  `@oh-my-pi/pi-agent-core` (`compaction/shake`, `compaction/pruning`) are not
  copied into the sources but are bundled into the published files. The edit
  and web-reading engines are not vendored: they live in upstream's Rust crates
  and reach this plugin through the `@oh-my-pi/pi-natives` dependency, which
  ships upstream's compiled binary.
- upstream hashline **test fixtures** for regression testing in
  `tests/fixtures/hashline.json` (adapted from
  `crates/pi-edit/tests/fixtures/hashline/`), MIT, same notice below.

It also contains a verbatim copy of one upstream file set from the project
[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness):

- `presets/baseline/standard.patch.yml` and `presets/baseline/ptc.patch.yml` are
  byte-for-byte copies of `packages/bundle/web-app/presets/standard.patch.yml`
  and `ptc.patch.yml` from the dsh release this plugin pins. They are vendored
  as the **input** to `scripts/build-preset-patches.mjs`, which derives this
  plugin's own two agent-preset declarations from them; the generated files are
  `presets/tool-plus-{standard,ptc}.patch.yml`. MIT, notice below.

The command lines of zstd (BSD-3-Clause) and XZ Utils (0BSD) are vendored in
`crates/dsh-cmds/vendor/`. They are not part of this package but of
`@xiaoso/dsh-tool-plus-cmds`; see `crates/dsh-cmds/THIRD_PARTY_NOTICES.md`.

---

oh-my-pi - MIT

-- License

(The MIT License)

Copyright (c) 2025 Mario Zechner
Copyright (c) 2025-2026 Can Bölük

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

deepseek-harness - MIT

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

