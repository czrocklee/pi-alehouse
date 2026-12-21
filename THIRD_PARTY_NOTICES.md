# Third-party notices

Pi Alehouse is © 2026 Yang Li and MIT licensed; see [LICENSE](LICENSE). This
root notice records the runtime `yaml@2.9.1` notice, the pinned host SDK peer
notices and reproduced MIT texts for the four products in this repository; see
[docs/third-party-integrations.md](https://github.com/czrocklee/pi-alehouse/blob/main/docs/third-party-integrations.md) for
integration boundaries. Dependencies remain subject to their own licenses;
inspect the lockfile and redistributed package licenses before distribution.

## yaml 2.9.1

Steward and Lantern use the public `yaml` package (`yaml@2.9.1`) as a
pinned dependency for reading `alehouse.yaml`, not Pi's private installation. Its installed `LICENSE` (ISC) reads:

Copyright Eemeli Aro <eemeli@gmail.com>

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.

## Pi 1.10.0 (`@earendil-works/*`)

The host supplies Pi at runtime; the development lockfile pins `@earendil-works`
packages at **1.10.0** (`pi-agent-core`, `pi-ai`, `pi-codemode`,
`pi-coding-agent`, `pi-mcp`, `pi-schema`, `pi-telemetry`, and `pi-tui`). Their
installed `package.json` files declare `"license": "MIT"` but ship no top-level
`LICENSE` file. The text below was reproduced and verified against
https://github.com/earendil-works/pi/blob/v1.10.0/LICENSE.

`pi-schema` additionally ships `THIRD_PARTY_NOTICES/typebox-LICENSE` for its
bundled TypeBox-derived code; retain that file when distributing the package.
Its copyright notice is also reproduced below under the shared MIT terms.
`pi-mcp` ships `THIRD_PARTY_NOTICES/modelcontextprotocol-typescript-sdk.txt`;
retain that file when distributing the package. Its copyright notice is also
reproduced below under the shared MIT terms.

MIT License

Copyright (c) 2026 Earendil Inc.

### TypeBox (bundled in pi-schema; `typebox` 1.3.27 host peer)

Hearth's Pi runtime and Steward declare the standalone `typebox` package as a
host-supplied peer; neither redistributes it.

MIT License

Copyright (c) 2017-2026 Haydn Paterson

### Model Context Protocol TypeScript SDK (bundled in pi-mcp)

MIT License

Copyright (c) 2024 Anthropic, PBC

## pi-subagents 21.7.0

Reference for Hearth's child lifecycle ordering and the compatibility aliases
(`subagents:child:*`) it repeats its own notices under; no manager, runner or tool implementation was copied. Steward's main-screen widget
deliberately reproduces pi-subagents' display vocabulary, so its notice is
reproduced whether or not that counts as a substantial portion. Its copyright
line is taken verbatim from the upstream `LICENSE`. Source:
https://github.com/gotgenes/pi-packages/blob/b3b6159399f541fd0623f65818557dd3e707a34f/packages/pi-subagents/LICENSE

MIT License

Copyright (c) 2026 tintinweb

## Shared MIT terms

All MIT licenses reproduced above carry the same terms:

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
