#!/usr/bin/env bash
# build.sh: make a Postern node image from PureDarwin's signed minimal release. No Nix, no root.
#
#   ./build.sh [--out DIR] [--cache DIR] [--postern-src DIR] [--root-mb N]
#
# 1. fetches and verifies three pinned inputs (cached in --cache, default ./cache):
#      PureDarwin 2026.12.1 minimal x86_64 image   SHA256SUMS signed by the release key, and the pin below
#      Node.js 24.24.0 darwin-x64                  sha512 pin (the Node.js Foundation's signed build)
#      Postern lab/postern-0.0.2-p2p @ b7a30a1     sha256 of every shipped file (pins/postern-0.0.2-p2p.sha256)
# 2. grows the image's ext4 root partition (PureDarwin's minimal root has ~108 MB free; Node.js is 126 MB)
# 3. writes the Postern layer into the root filesystem with debugfs, every file owned by root,
#    appends the login banner hook to the release's /etc/profile (rootfs-append/), and makes
#    root's login shell zsh so the console reads it
# 4. checks the result (GPT, boot code, ESP unchanged, e2fsck clean, files read back) and writes
#    DIR/postern-node.img (default ./out) with its sha256
#
# Everything else in the image is PureDarwin's release, byte for byte. Needs: bash, curl, git
# (unless --postern-src), ssh-keygen, zstd, sgdisk (gptfdisk), e2fsprogs (debugfs, e2fsck, resize2fs),
# and sha256sum/sha512sum or shasum. On macOS: brew install e2fsprogs gptfdisk zstd, then put
# "$(brew --prefix e2fsprogs)/sbin" on PATH.
set -euo pipefail

# ------------------------------------------------------------------ pins

PD_VERSION=2026.12.1
PD_IMAGE=puredarwin-minimal-2026.12.1.20261218.1115.111aea1-x86_64.img.zst
PD_IMAGE_SHA256=2b23dce03ad16b9f996794ace231c2479b38ab3ae8132afd11ae186a243e6c94
PD_RELEASE_URL=https://github.com/PureDarwin/PureDarwin/releases/download/v$PD_VERSION
# tools/release/allowed_signers in PureDarwin's tree: the key on the release hardware (pdkey),
# SHA256:yg8LEeGBB2wPoEfpu0r04RG4G2hyiELbrYSYmzROCSA
PD_ALLOWED_SIGNERS='release@puredarwin.org namespaces="git,puredarwin-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIH/burPlWhIXD9Qg6kTmNXjSdwdBT2dUy/xY6nKcfqH6'
# what the release image's root partition is; anything else is not the image this script knows
PD_ROOT_NAME="Darwin ext4 Root"
PD_ROOT_TYPE=0FC63DAF-8483-4772-8E79-3D69D8477DE4

NODE_VERSION=24.24.0
NODE_TGZ=node-darwin-x64-$NODE_VERSION.tgz
NODE_URL=https://registry.npmjs.org/node-darwin-x64/-/$NODE_TGZ
NODE_SHA512=d7557712188681a4676c34d87b1ca983502c15d5d6ad4f9dcc7e4ffbfbc0bae2768041c657c042762329a7bc8522f85936ca086b8846dea7a274d91b85e4f6ad

POSTERN_REPO=https://github.com/selfdriven-octo/postern.git
POSTERN_REV=b7a30a17a399ac1811926065f605806006654441
POSTERN_LAB=lab/postern-0.0.2-p2p

# file times in the new files, so two builds of the same inputs give the same image: the release's
SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-1797592500}

# ------------------------------------------------------------------ arguments

HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$HERE/out
CACHE=$HERE/cache
POSTERN_SRC=
ROOT_MB=1024
while [ $# -gt 0 ]; do
  case $1 in
    --out) OUT=$2; shift 2 ;;
    --cache) CACHE=$2; shift 2 ;;
    --postern-src) POSTERN_SRC=$2; shift 2 ;;
    --root-mb) ROOT_MB=$2; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "build.sh: unknown argument $1 (--help)" >&2; exit 2 ;;
  esac
done

say() { printf '==> %s\n' "$*"; }
die() { printf 'build.sh: %s\n' "$*" >&2; exit 1; }

# ------------------------------------------------------------------ tools

need() { command -v "$1" >/dev/null 2>&1 || die "needs $1 ($2)"; }
need curl curl
need ssh-keygen OpenSSH
need zstd zstd
need sgdisk "gptfdisk"
for t in debugfs e2fsck resize2fs; do need $t "e2fsprogs; on macOS put \$(brew --prefix e2fsprogs)/sbin on PATH"; done
[ -n "$POSTERN_SRC" ] || need git git

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
sha512() { if command -v sha512sum >/dev/null; then sha512sum "$1" | cut -d' ' -f1; else shasum -a 512 "$1" | cut -d' ' -f1; fi; }
filesize() { wc -c < "$1" | tr -d ' '; }
# grow (or make) a file to N MiB without writing the zeros
extend_mib() { dd if=/dev/zero of="$1" bs=1048576 count=0 seek="$2" 2>/dev/null; }

export E2FSPROGS_FAKE_TIME=$SOURCE_DATE_EPOCH

case $ROOT_MB in ''|*[!0-9]*) die "--root-mb takes a number of MiB" ;; esac

mkdir -p "$CACHE" "$OUT"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/postern-build.XXXXXX")
[ -n "${KEEP_WORK:-}" ] || trap 'rm -rf "$WORK"' EXIT

fetch() { # url file
  [ -s "$2" ] && return 0
  say "fetching $(basename "$2")"
  curl -fL --retry 3 --proto '=https' -o "$2.part" "$1"
  mv "$2.part" "$2"
}

# ------------------------------------------------------------------ 1. inputs

fetch "$PD_RELEASE_URL/SHA256SUMS" "$CACHE/SHA256SUMS"
fetch "$PD_RELEASE_URL/SHA256SUMS.sig" "$CACHE/SHA256SUMS.sig"
fetch "$PD_RELEASE_URL/$PD_IMAGE" "$CACHE/$PD_IMAGE"
printf '%s\n' "$PD_ALLOWED_SIGNERS" > "$WORK/allowed_signers"
ssh-keygen -Y verify -n puredarwin-release -f "$WORK/allowed_signers" -I release@puredarwin.org \
  -s "$CACHE/SHA256SUMS.sig" < "$CACHE/SHA256SUMS" >/dev/null \
  || die "SHA256SUMS is not signed by PureDarwin's release key"
listed=$(awk -v f="$PD_IMAGE" '$2 == f { print $1 }' "$CACHE/SHA256SUMS")
[ "$listed" = "$PD_IMAGE_SHA256" ] || die "the signed SHA256SUMS does not list the pinned hash for $PD_IMAGE"
[ "$(sha256 "$CACHE/$PD_IMAGE")" = "$PD_IMAGE_SHA256" ] || die "$PD_IMAGE does not match its hash"
say "PureDarwin $PD_VERSION minimal: signature and hash verified"

fetch "$NODE_URL" "$CACHE/$NODE_TGZ"
[ "$(sha512 "$CACHE/$NODE_TGZ")" = "$NODE_SHA512" ] || die "$NODE_TGZ does not match its hash"
say "Node.js $NODE_VERSION darwin-x64: hash verified"

if [ -z "$POSTERN_SRC" ]; then
  POSTERN_SRC=$CACHE/postern-$POSTERN_REV
  if [ ! -d "$POSTERN_SRC/.git" ]; then
    say "fetching Postern at ${POSTERN_REV:0:7}"
    rm -rf "$POSTERN_SRC"
    git init -q "$POSTERN_SRC"
    git -C "$POSTERN_SRC" fetch -q --depth 1 "$POSTERN_REPO" "$POSTERN_REV"
    git -C "$POSTERN_SRC" -c advice.detachedHead=false checkout -q FETCH_HEAD
  fi
fi
APP_SRC=$POSTERN_SRC/$POSTERN_LAB
[ -d "$APP_SRC" ] || die "no $POSTERN_LAB in $POSTERN_SRC"
MANIFEST=$HERE/pins/postern-0.0.2-p2p.sha256
n=0
while read -r want rel; do
  case $rel in *[!A-Za-z0-9._/@+-]*|/*|*..*) die "unexpected path in the manifest: $rel" ;; esac
  [ -f "$APP_SRC/$rel" ] || die "Postern file missing: $rel"
  [ "$(sha256 "$APP_SRC/$rel")" = "$want" ] || die "Postern file differs from the pinned revision: $rel"
  n=$((n + 1))
done < "$MANIFEST"
say "Postern ${POSTERN_REV:0:7}: $n files verified"

# ------------------------------------------------------------------ 2. the staging tree

STAGE=$WORK/stage
mkdir -p "$STAGE/usr/local/postern/node/bin" "$STAGE/usr/local/postern/app" "$STAGE/usr/local/postern/os"
tar -xzf "$CACHE/$NODE_TGZ" -C "$WORK" package/bin/node package/LICENSE
cp "$WORK/package/bin/node" "$STAGE/usr/local/postern/node/bin/node"
cp "$WORK/package/LICENSE" "$STAGE/usr/local/postern/node/LICENSE"
while read -r _ rel; do
  mkdir -p "$STAGE/usr/local/postern/app/$(dirname "$rel")"
  cp "$APP_SRC/$rel" "$STAGE/usr/local/postern/app/$rel"
done < "$MANIFEST"
cp "$HERE"/os/*.js "$STAGE/usr/local/postern/os/"
cp -R "$HERE/rootfs/." "$STAGE/"
# modes: directories 755, files 644, the two programs 755
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +
chmod 755 "$STAGE/usr/local/postern/node/bin/node" "$STAGE/usr/bin/postern"
if [ -n "$(find "$STAGE" \( -name '*.key.json' -o -name 'roster.json' -o -name 'peers.json' \))" ]; then
  die "a key or enrolment file in the staging tree; nothing ships with one"
fi

# ------------------------------------------------------------------ 3. the image

say "unpacking the release image"
DISK=$WORK/release.img
zstd -d -q --long=31 "$CACHE/$PD_IMAGE" -o "$DISK"

field() { sgdisk -i "$1" "$DISK" | sed -n "s/^$2: *//p"; }
ROOT_START=$(field 2 'First sector' | cut -d' ' -f1)
ROOT_SECTORS=$(field 2 'Partition size' | cut -d' ' -f1)
ROOT_GUID=$(field 2 'Partition unique GUID')
ROOT_TYPE=$(field 2 'Partition GUID code' | cut -d' ' -f1)
ROOT_LABEL=$(field 2 'Partition name' | sed "s/^'//; s/'$//")
[ "$ROOT_TYPE" = "$PD_ROOT_TYPE" ] && [ "$ROOT_LABEL" = "$PD_ROOT_NAME" ] || die "partition 2 is not PureDarwin's ext4 root"
[ $((ROOT_START % 2048)) -eq 0 ] && [ $((ROOT_SECTORS % 2048)) -eq 0 ] || die "the root partition is not MiB-aligned"
ROOT_AT_MIB=$((ROOT_START / 2048))
OLD_ROOT_MIB=$((ROOT_SECTORS / 2048))
[ "$ROOT_MB" -gt "$OLD_ROOT_MIB" ] || die "--root-mb must be more than the release's $OLD_ROOT_MIB MiB"

ROOT=$WORK/root.ext4
dd if="$DISK" of="$ROOT" bs=1048576 skip=$ROOT_AT_MIB count=$OLD_ROOT_MIB 2>/dev/null
e2fsck -fn "$ROOT" >/dev/null 2>&1 || die "the release's root filesystem does not check clean"

say "growing the root filesystem from $OLD_ROOT_MIB to $ROOT_MB MiB"
extend_mib "$ROOT" "$ROOT_MB"
resize2fs "$ROOT" >/dev/null 2>&1 || die "resize2fs failed"

# debugfs keeps going after a failed command; anything it prints that is not an echo is an error
run_debugfs() { # cmdfile
  local outp
  outp=$(debugfs -w -f "$1" "$ROOT" 2>&1 | grep -v -e '^debugfs [0-9]' -e '^debugfs: ' -e '^Allocated inode: ' || true)
  [ -z "$outp" ] || die "debugfs: $outp"
}

# the directories the layer lands in must exist, and none of its files may
CHECK=$WORK/check.cmds
: > "$CHECK"
for d in /usr/local /usr/bin /etc /System/Library/LaunchDaemons /etc/profile /bin/zsh; do echo "stat $d" >> "$CHECK"; done
(cd "$STAGE" && find . -type f | sed 's|^\.||') | while read -r f; do echo "stat $f" >> "$CHECK"; done
found=$(debugfs -f "$CHECK" "$ROOT" 2>&1 | grep -c '^Inode:' || true)
[ "$found" -eq 6 ] || die "the release image is not laid out as expected (or already has the Postern layer)"

say "writing the Postern layer into the root filesystem"
CMDS=$WORK/write.cmds
: > "$CMDS"
(cd "$STAGE" && find . -mindepth 1 -type d | sed 's|^\.||' | LC_ALL=C sort) | while read -r d; do
  case $d in /usr|/usr/local|/usr/bin|/etc|/System|/System/Library|/System/Library/LaunchDaemons) continue ;; esac
  printf 'mkdir %s\nsif %s mode 040755\nsif %s uid 0\nsif %s gid 0\n' "$d" "$d" "$d" "$d" >> "$CMDS"
done
(cd "$STAGE" && find . -type f | sed 's|^\.||' | LC_ALL=C sort) | while read -r f; do
  if [ -x "$STAGE$f" ]; then mode=0100755; else mode=0100644; fi
  printf 'write %s %s\nsif %s mode %s\nsif %s uid 0\nsif %s gid 0\n' "$STAGE$f" "$f" "$f" "$mode" "$f" "$f" >> "$CMDS"
done
# files of the release that get lines appended (rootfs-append/): the release's text, then ours
(cd "$HERE/rootfs-append" && find . -type f | sed 's|^\.||' | LC_ALL=C sort) | while read -r f; do
  mkdir -p "$WORK/append$(dirname "$f")"
  debugfs -R "cat $f" "$ROOT" 2>/dev/null > "$WORK/append$f"
  [ -s "$WORK/append$f" ] || die "the release has no $f to append to"
  grep -q 'Postern node OS' "$WORK/append$f" && die "$f already has the Postern lines"
  cat "$HERE/rootfs-append$f" >> "$WORK/append$f"
  printf 'rm %s\nwrite %s %s\nsif %s mode 0100644\nsif %s uid 0\nsif %s gid 0\n' \
    "$f" "$WORK/append$f" "$f" "$f" "$f" "$f" >> "$CMDS"
done
# root's login shell becomes zsh. The release's /bin/sh is a launcher that starts zsh as a plain sh,
# which reads no startup file, so the console would never show the node; a zsh login shell reads
# /etc/zprofile, which reads /etc/profile.
for f in /etc/passwd /etc/master.passwd; do
  mkdir -p "$WORK/append$(dirname "$f")"
  debugfs -R "cat $f" "$ROOT" 2>/dev/null > "$WORK/release-$(basename "$f")"
  awk -F: -v OFS=: '$1 == "root" && $NF == "/bin/sh" { $NF = "/bin/zsh"; n++ } { print } END { exit n == 1 ? 0 : 1 }' \
    "$WORK/release-$(basename "$f")" > "$WORK/append$f" || die "$f: root's shell is not /bin/sh as expected"
  mode=$(debugfs -R "stat $f" "$ROOT" 2>/dev/null | sed -n 's/.*Mode: *\(0[0-7]*\).*/\1/p')
  case $mode in 0644|0600) ;; *) die "$f has an unexpected mode ($mode)" ;; esac
  printf 'rm %s\nwrite %s %s\nsif %s mode 0100%s\nsif %s uid 0\nsif %s gid 0\n' \
    "$f" "$WORK/append$f" "$f" "$f" "${mode#0}" "$f" "$f" >> "$CMDS"
done
run_debugfs "$CMDS"

e2fsck -fn "$ROOT" >/dev/null 2>&1 || die "the root filesystem does not check clean after writing"
# read every file back
(cd "$STAGE" && find . -type f | sed 's|^\.||') | while read -r f; do
  [ "$(debugfs -R "cat $f" "$ROOT" 2>/dev/null | (sha256sum 2>/dev/null || shasum -a 256) | cut -d' ' -f1)" = "$(sha256 "$STAGE$f")" ] \
    || die "$f does not read back"
done
(cd "$WORK/append" && find . -type f | sed 's|^\.||') | while read -r f; do
  [ "$(debugfs -R "cat $f" "$ROOT" 2>/dev/null | (sha256sum 2>/dev/null || shasum -a 256) | cut -d' ' -f1)" = "$(sha256 "$WORK/append$f")" ] \
    || die "$f does not read back"
done

say "laying out the disk"
IMG=$WORK/postern-node.img
dd if="$DISK" of="$IMG" bs=1048576 count=$ROOT_AT_MIB 2>/dev/null  # MBR boot code, GPT, legacy loader, ESP
extend_mib "$IMG" $((ROOT_AT_MIB + ROOT_MB + 1))
sgdisk -e "$IMG" >/dev/null 2>&1 || true   # backup GPT to the new end (the old one was cut off)
sgdisk -d 2 -n "2:$ROOT_START:+${ROOT_MB}M" -t "2:$PD_ROOT_TYPE" -c "2:$PD_ROOT_NAME" -u "2:$ROOT_GUID" "$IMG" >/dev/null
# sgdisk rewrites the protective MBR; the legacy-BIOS stage1 and disk signature in its first 446
# bytes are the release's
dd if="$DISK" of="$IMG" bs=446 count=1 conv=notrunc 2>/dev/null
dd if="$ROOT" of="$IMG" bs=1048576 seek=$ROOT_AT_MIB conv=notrunc 2>/dev/null

grep -q 'No problems found' <<< "$(sgdisk -v "$IMG" 2>&1)" || die "the new partition table does not verify"
[ "$(field 1 'First sector')" = "$(DISK=$IMG field 1 'First sector')" ] || die "the ESP moved"
cmp -s <(dd if="$DISK" bs=1048576 count=$ROOT_AT_MIB 2>/dev/null | tail -c +$((34 * 512 + 1))) \
       <(dd if="$IMG" bs=1048576 count=$ROOT_AT_MIB 2>/dev/null | tail -c +$((34 * 512 + 1))) \
  || die "the legacy loader or the ESP changed"
cmp -s <(head -c 446 "$DISK") <(head -c 446 "$IMG") || die "the MBR boot code changed"
[ "$(DISK=$IMG field 2 'Partition unique GUID')" = "$ROOT_GUID" ] || die "the root partition lost its GUID"

mv "$IMG" "$OUT/postern-node.img"
(cd "$OUT" && printf '%s  postern-node.img\n' "$(sha256 postern-node.img)" > postern-node.img.sha256)
cat > "$OUT/BUILDINFO" <<EOF
postern node image
  base      PureDarwin $PD_VERSION $PD_IMAGE ($PD_IMAGE_SHA256), signature verified
  node      Node.js $NODE_VERSION darwin-x64 ($NODE_TGZ, sha512 $NODE_SHA512)
  postern   $POSTERN_REPO @ $POSTERN_REV, $POSTERN_LAB, $n files verified
  root      $ROOT_MB MiB ext4 (release: $OLD_ROOT_MIB MiB), file times $SOURCE_DATE_EPOCH
  image     $(cat "$OUT/postern-node.img.sha256")
EOF
say "done: $OUT/postern-node.img ($(( $(filesize "$OUT/postern-node.img") / 1048576 )) MiB)"
