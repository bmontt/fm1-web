#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Set up the Mac tool: build M-Flasher (the engine, MIT, github.com/jvitkauskas/m-flasher) from source
# at the version that the tool was tested with. Nothing is installed outside the data folder.
#
#   mac/setup.sh          build into ~/Library/Application Support/fm1/m-flasher
#   FM1_HOME=DIR          a different data folder
#   FM1_MFLASHER_SRC=URL  a different source for the clone (a local copy, a fork)
set -eu

REV=8fbece7348d758ac284325eed455781675ac95ff   # M-Flasher v0.12.1
DATA="${FM1_HOME:-$HOME/Library/Application Support/fm1}"
SRC="${FM1_MFLASHER_SRC:-https://github.com/jvitkauskas/m-flasher}"
HERE="$(cd "$(dirname "$0")" && pwd)"

[ "$(uname -s)" = Darwin ] || { echo "This tool is for macOS. On other systems, use M-Flasher itself."; exit 1; }
command -v git >/dev/null || { echo "git is necessary: run 'xcode-select --install'."; exit 1; }
command -v cargo >/dev/null || { echo "Rust is necessary to build M-Flasher: see https://rustup.rs, then run this script again."; exit 1; }
command -v python3 >/dev/null || { echo "python3 is necessary: run 'xcode-select --install'."; exit 1; }

mkdir -p "$DATA"
if [ ! -d "$DATA/m-flasher/.git" ]; then
  git clone "$SRC" "$DATA/m-flasher"
fi
git -C "$DATA/m-flasher" cat-file -e "$REV^{commit}" 2>/dev/null || git -C "$DATA/m-flasher" fetch --tags origin
git -C "$DATA/m-flasher" checkout --quiet --detach "$REV"
(cd "$DATA/m-flasher" && cargo build --release --locked)

echo
echo "M-Flasher: $("$DATA/m-flasher/target/release/m-flasher" --version 2>/dev/null || echo built)"
echo "Start the picker:   $HERE/fm1"
echo "Optional, to type 'fm1' from each folder:   ln -s \"$HERE/fm1\" /usr/local/bin/fm1"
