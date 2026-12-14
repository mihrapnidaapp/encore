"""Sets the Encore web app version in web/index.html and web/sw.js.

The service worker keeps the old files until its cache name changes, so run this
before every web release:  python tools/web_version.py 1.0.1
"""
import re
import sys
from pathlib import Path

web = Path(__file__).resolve().parent.parent / "web"
if len(sys.argv) != 2 or not re.fullmatch(r"\d+\.\d+\.\d+", sys.argv[1]):
    sys.exit("usage: python tools/web_version.py <major.minor.patch>")
version = sys.argv[1]

index = web / "index.html"
text = index.read_text(encoding="utf-8")
text = re.sub(r'window\.ENCORE_VERSION = "[^"]*"', f'window.ENCORE_VERSION = "{version}"', text)
index.write_text(text, encoding="utf-8")

sw = web / "sw.js"
text = sw.read_text(encoding="utf-8")
text = re.sub(r'const VERSION = "encore-web-[^"]*"', f'const VERSION = "encore-web-{version}"', text)
sw.write_text(text, encoding="utf-8")

print(f"Web app version set to {version}")
