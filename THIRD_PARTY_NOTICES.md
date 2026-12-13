# Third-Party Notices

This file identifies notable third-party components or names associated with building or using enCounter. The enCounter source code itself is licensed under the MIT License unless a file states otherwise.

## PyInstaller

Windows and Linux standalone builds may be created using PyInstaller. PyInstaller is a separate project with its own license terms and bootloader exception. PyInstaller is a build dependency and is not the license for enCounter itself. Its bundle exception permits distribution of generated application bundles under the application's chosen license, subject to the licenses of bundled dependencies. See https://pyinstaller.org/en/stable/license.html.

## Python

Packaged standalone builds may include components of the Python runtime. Python is distributed under its own license terms by the Python Software Foundation and other contributors. See https://docs.python.org/3.12/license.html for Python 3.12 (the CI build series). Other runtime versions and bundled libraries have their own applicable notices. The actual runtime license and copyright notices must accompany distributed components as required; this overview is not a substitute for those notices.

## Portable runtime notices

Portable builds include a `licenses/` directory with runtime license and copyright documents and a hashed `runtime-inventory.json`. The inventory identifies the actual build-specific components and versions; do not assume the two platforms use identical Python or library versions. The Alpha 4 candidate packages were audited for the presence and integrity of these files. See [Portable runtime licenses and build provenance](docs/PORTABLE_RUNTIME_LICENSES.md) for collection and distribution requirements.

The Windows package includes Microsoft runtime components governed by the applicable Microsoft terms and the additional Windows conditions in the bundled Python license. These are separate from enCounter's MIT terms. Inclusion of the notices does not establish redistribution authorization or replace any required downstream terms. The standalone Windows release candidate includes the pinned `licenses/Windows-Runtime-Agreement.txt` and requires affirmative first-launch acceptance. Public Windows binary distribution remains on hold pending applicable redistribution and distribution-process review. Confirm the exact binary rights, downstream terms, distributor assent and publication channels before redistribution; the acceptance gate does not establish legal clearance.

## Node.js

Node.js is used only as an optional development/test runtime for the repository's automated JavaScript tests. Node.js is not required by packaged enCounter users and is distributed under its own license terms.

## Third-party game and product names

Names of third-party tabletop games, systems, products, publishers, companies, and trademarks that may appear in compatibility labels or documentation remain the property of their respective owners. Such references do not imply endorsement, sponsorship, or affiliation.

## User-added content

enCounter can load user-provided images and data. User-added files are not automatically relicensed merely because they are loaded into enCounter. Users are responsible for the rights needed for content they add or redistribute.

## D&D System Reference Document 5.1 and D&D 5e SRD API

enCounter's optional D&D 5E Compendium provider can retrieve 2014 creature data from the D&D 5e SRD API maintained by the 5e-bits project. The provider uses the API's 2014 monster resource and filters the returned monster index locally in enCounter. Retrieved creature records are adapted into enCounter's data model and displayed with its own interface; local copies may be modified by the user. This material is separate from enCounter's MIT-licensed source code.

This work includes material taken from the System Reference Document 5.1 (“SRD 5.1”) by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.

SRD material remains subject to CC BY 4.0, including its Section 5 disclaimer and limitation of liability.

D&D 5e SRD API: https://www.dnd5eapi.co/

5e-bits project: https://github.com/5e-bits/5e-srd-api

enCounter does not bundle or automatically import remote creature artwork from this provider. Users may save retrieved SRD creature data as editable local Library entries.
