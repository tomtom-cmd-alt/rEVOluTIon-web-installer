# rEVOluTIon Web Installer

A static GitHub Pages installer for [rEVOluTIon](https://github.com/Adamkadaban/rEVOluTIon), with a responsive interface, app selection, direct calculator USB transfer, and live progress output.

## Browser and device requirements

- TI-84 Evo with OS `7.0.0.3996`, `7.1.0.4421`, or `7.1.0.4404`.
- Desktop Chrome or Edge with Web Serial enabled, served from HTTPS.
- USB-C data cable; calculator awake on its home grid.

The page layout works on phones, but most mobile browsers cannot access the calculator's USB serial interface. iOS/iPadOS Safari is not supported. Use the official [desktop installer](https://github.com/Adamkadaban/rEVOluTIon/releases/latest) if Web Serial is unavailable.

## Install behavior

The browser connects directly to the calculator. It does not send calculator data to a server. The installer checks the reported firmware, existing archive names, and available archive space before it writes. It will stop rather than overwrite a file or erase anything. If a transfer fails, some earlier files may already have been staged; keep the calculator connected and use the official recovery guidance.

After the page reports a completed transfer, open the calculator's Python App, select `EVOSETUP`, and press Enter. EVOKER appears on the home grid. Rebooting returns the calculator to stock; run EVOSETUP again after reboot to restore EVOKER.

## Publish with GitHub Pages

The first deployment requires a repository owner to enable Pages: open **Settings → Pages**, set the build and deployment source to **GitHub Actions**, then run the **Deploy web installer** workflow. The Pages API is not available to this session's GitHub App, so it cannot enable the site itself. Once Pages is enabled, pushes to `main` deploy automatically at `https://tomtom-cmd-alt.github.io/rEVOluTIon-web-installer/`.

## Development

The Pages workflow tests the Kermit/CBOR browser protocol and builds the static deployment directory. `scripts/build_payloads.py` downloads the upstream rEVOluTIon source at the pinned commit `10aa16fc34d76b4c5afc1e6a746c76e745d9899b`, validates the package assets against their SHA-256 manifest, and generates transfer payloads for the three supported OS versions.

Run the protocol tests with:

```sh
node --test tests/protocol.test.js
```

Build the payload manifest with:

```sh
python3 scripts/build_payloads.py --output /tmp/install-payloads.json
```

The generated payloads are not committed. The Pages deployment workflow builds them from the pinned upstream source each time it deploys. rEVOluTIon and its installer payloads are licensed under GPL-3.0; see the [upstream license](https://github.com/Adamkadaban/rEVOluTIon/blob/v2.2.1/LICENSE) and [third-party notices](https://github.com/Adamkadaban/rEVOluTIon/blob/v2.2.1/THIRD_PARTY_NOTICES.md).
