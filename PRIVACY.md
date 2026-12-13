# Privacy

enCounter is designed as a local-first application.

## Data stored by the application

enCounter may store encounter information, Library entries, settings, recovery snapshots, asset references, and exported backup data on the user's computer.

Browser application data is stored in IndexedDB. Disk backups, exports, imports, and user-supplied assets may also be stored in the enCounter folder.

## Windows runtime agreement

The standalone Windows release requires affirmative acceptance of its applicable runtime agreement before starting the server. The intended production acceptance record is stored per Windows user under `%LOCALAPPDATA%\enCounter\license-runtime\acceptance.json` and contains the agreement version, SHA-256, schema, purpose and acceptance flag. It contains no name or email address and enCounter does not transmit it. Changes to the terms require renewed acceptance. The source and Linux versions do not use this Windows runtime record.

## Network behavior

The current Alpha launcher binds its local web server to `127.0.0.1`. enCounter does not intentionally transmit encounter or Library content to an enCounter-operated cloud service.

The local HTTP server restricts browser-accessible files to enCounter application resources, public legal/documentation files, and supported asset types. Runtime backup files under `data/` and development/build source files are not intentionally exposed through the local HTTP server.

The optional D&D 5E Compendium can contact the third-party D&D 5e SRD API at `https://www.dnd5eapi.co/` when retrieving the creature index or an individual creature record. Search filtering is performed locally. These requests do not include encounter or Library records; the service may receive ordinary network request metadata, such as the source IP address. Previously cached data may be used when available.

Browser, operating-system, security software, and third-party services used by the user are outside enCounter's control and may have their own privacy behavior.

## AI development disclosure

Generative AI tools have been used to assist with development of enCounter. This development-time use is separate from runtime behavior. The current application does not include generative-AI functionality and does not intentionally send encounter, Library, or campaign data to an AI service.

See `AI_ASSISTANCE.md` for details.
