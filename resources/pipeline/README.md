# Scientific reference

Shared scientific policies, schemas and Python reference implementation for the canonical ZTF evidence packet. The browser research service uses the JavaScript implementation in `cloud/runner-js/`.

Run the reference tests from the repository root:

```sh
npm run test:python
```

Regenerate the package manifest after changing packaged resources:

```sh
npm run manifest:pipeline
```

See [source attribution](SOURCES.md) and [limitations](KNOWN_LIMITATIONS.md).
