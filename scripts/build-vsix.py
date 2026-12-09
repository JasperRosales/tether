#!/usr/bin/env python3
"""Package vscode-extension/ as a .vsix for local testing, no npm needed.

    python3 scripts/build-vsix.py                       # no bundled server
    python3 scripts/build-vsix.py --target linux-x64 --binary target/release/tether

The browser extension is always bundled. Releases are packaged by
.github/workflows/publish.yml with the official vsce instead. Install with:
    code --install-extension dist/tether-web-ai-<version>[-<target>].vsix
"""
import argparse
import json
import pathlib
import zipfile
from xml.sax.saxutils import escape

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "vscode-extension"
pkg = json.loads((SRC / "package.json").read_text())

cli = argparse.ArgumentParser()
cli.add_argument("--target", help="platform, e.g. linux-x64, darwin-arm64, win32-x64")
cli.add_argument("--binary", type=pathlib.Path, help="tether binary to bundle (needs --target)")
args = cli.parse_args()
if args.binary and not args.target:
    cli.error("--binary needs --target")
suffix = f"-{args.target}" if args.target else ""
out = ROOT / "dist" / f"{pkg['name']}-{pkg['version']}{suffix}.vsix"
target_attr = f' TargetPlatform="{args.target}"' if args.target else ""

CONTENT_TYPES = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension=".json" ContentType="application/json"/>
<Default Extension=".js" ContentType="application/javascript"/>
<Default Extension=".png" ContentType="image/png"/>
<Default Extension=".md" ContentType="text/markdown"/>
<Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
"""

MANIFEST = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{pkg['name']}" Version="{pkg['version']}" Publisher="{pkg['publisher']}"{target_attr} />
    <DisplayName>{escape(pkg['displayName'])}</DisplayName>
    <Description xml:space="preserve">{escape(pkg['description'])}</Description>
    <Categories>{escape(','.join(pkg.get('categories', [])))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{escape(pkg['engines']['vscode'])}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
    </Properties>
    <Icon>extension/icon.png</Icon>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/icon.png" Addressable="true" />
  </Assets>
</PackageManifest>
"""

out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", CONTENT_TYPES)
    z.writestr("extension.vsixmanifest", MANIFEST)
    for f in sorted(SRC.rglob("*")):
        if f.is_file() and not {"node_modules", "bin", "browser-extension"} & set(f.relative_to(SRC).parts[:1]):
            z.write(f, "extension/" + f.relative_to(SRC).as_posix())
    for f in sorted((ROOT / "browser-extension").rglob("*")):
        if f.is_file() and f.name != "connection.json":  # holds a token when tether wrote one here
            z.write(f, "extension/browser-extension/" + f.relative_to(ROOT / "browser-extension").as_posix())
    if args.binary:
        name = "tether.exe" if args.target.startswith("win32") else "tether"
        info = zipfile.ZipInfo(f"extension/bin/{name}")
        info.external_attr = 0o755 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, args.binary.read_bytes())
print(out)
