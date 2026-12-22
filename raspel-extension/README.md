# Gloam desktop companion for Raspel

This experimental Chrome extension accepts requests from the top-level page at `https://gloam.trade`. It forwards canonical subject and question digests to one fixed native host, `org.raspel.gloam`. It has no access to wallet keys or witness credentials. Treat both the website and extension as trusted. A compromised site can submit arbitrary questions and consume budget.

## Run the isolated integration test

Use a sibling [Raspel checkout](https://github.com/gloamlabs/raspel/tree/b2b49f82230e6d93592818ab2a2f5b31a37823c2) with Rust installed. The macOS test requires Node 24, Gloam app and MCP dependencies, Playwright Chromium and OpenSSL 3 or 4 on PATH. Run from the Gloam root.

```sh
cargo build -j 2 --locked --manifest-path ../raspel/continuity/Cargo.toml --bins
node app/scripts/selftest-raspel-companion.cjs
```

The test builds three Groth16 proofs from one synthetic note and verifies them with the test circuit. It uses the derived question and marker digests in an isolated Chromium profile with this extension and a temporary native host. Playwright serves the fixture, browser client, worker and Wasm entirely from local files. Four separate TLS servers run on loopback. No personal browser configuration is modified.

The first proof is admitted. The test clears its own browser database and stops one witness. A minimum one base unit higher is denied. The original minimum remains usable with another reader. Taking a second witness offline blocks even a repeat. All four processes share a computer, so the test cannot establish independence of operators or storage.

## Host contract

For a private test installation, provision the [Raspel roster](https://github.com/gloamlabs/raspel/blob/b2b49f82230e6d93592818ab2a2f5b31a37823c2/continuity/PREDICATES.md) once. The native host runs the compiled `raspel-bridge` with a fixed absolute `RASPEL_ROSTER` directory. Keep the binary, launcher and secrets outside the checkout and browser profile. Restrict access to the owning user. Never supply enrollment options from browser messages.

Follow [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) for the host manifest. Use `type` set to `stdio`, the exact host name above and only `chrome-extension://<pinned-id>/` in `allowed_origins`. Pin that ID in the [app build](../app/src/lib/raspel/README.md#optional-witnessed-history). The ID and build flag are public. Credentials belong only to the native host. The host must be available before creating a proof. This code does not install, enroll or enable a production service.
