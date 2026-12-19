#!/usr/bin/env bash
# run-vm.sh: boot the node image in QEMU, the way PureDarwin's own runner does (q35, OVMF, AHCI,
# virtio-net), with the serial console on this terminal and the node's UDP port forwarded.
#
#   ./run-vm.sh [out/postern-node.img] [extra qemu arguments]
#
# The first run copies the image to .postern-node-vm/ and boots the copy from then on, so the node
# keeps its identity across boots (delete the directory for a new node). Settings:
#
#   POSTERN_VM_UDP_PORT   host port forwarded to the node (default 51820)
#   POSTERN_NODE_PORT     the node's port, /etc/postern/node.json (default 51820)
#   POSTERN_VM_DISPLAY    QEMU display (default none: serial console only)
#   POSTERN_VM_MEMORY     MiB (default 2048)
#   POSTERN_VM_STATE_DIR  where the copy and the UEFI variables live (default ./.postern-node-vm)
#   OVMF_CODE, OVMF_VARS  the x86_64 UEFI firmware, if not found in the usual places
#
# User-mode networking NATs inbound traffic: inside the guest every peer appears to come from
# 10.0.2.2. Do not pin peers to source IPs (--ip) while testing this way. Quit with ctrl-a x.
set -euo pipefail

src=${1:-out/postern-node.img}
[ $# -gt 0 ] && shift  # the rest goes to qemu
state=${POSTERN_VM_STATE_DIR:-.postern-node-vm}
udp=${POSTERN_VM_UDP_PORT:-51820}
node_port=${POSTERN_NODE_PORT:-51820}
[ -f "$src" ] || { echo "run-vm.sh: no image at $src (./build.sh makes one)" >&2; exit 1; }
command -v qemu-system-x86_64 >/dev/null || { echo "run-vm.sh: needs qemu-system-x86_64" >&2; exit 1; }

mkdir -p "$state"
disk=$state/postern-node.img
if [ ! -e "$disk" ]; then
  echo "run-vm.sh: copying the image to $disk"
  cp "$src" "$disk"
fi

find_first() { for f in "$@"; do [ -f "$f" ] && { echo "$f"; return 0; }; done; return 1; }
brew_share=$( (command -v brew >/dev/null && brew --prefix qemu 2>/dev/null) || true)/share/qemu
code=${OVMF_CODE:-$(find_first /usr/share/OVMF/OVMF_CODE_4M.fd /usr/share/OVMF/OVMF_CODE.fd \
  /usr/share/edk2/x64/OVMF_CODE.4m.fd /usr/share/edk2/x64/OVMF_CODE.fd /usr/share/edk2/ovmf/OVMF_CODE.fd \
  /usr/share/qemu/ovmf-x86_64-code.bin "$brew_share/edk2-x86_64-code.fd" || true)}
vars=${OVMF_VARS:-$(find_first /usr/share/OVMF/OVMF_VARS_4M.fd /usr/share/OVMF/OVMF_VARS.fd \
  /usr/share/edk2/x64/OVMF_VARS.4m.fd /usr/share/edk2/x64/OVMF_VARS.fd /usr/share/edk2/ovmf/OVMF_VARS.fd \
  /usr/share/qemu/ovmf-x86_64-vars.bin "$brew_share/edk2-i386-vars.fd" || true)}
[ -n "$code" ] && [ -n "$vars" ] || { echo "run-vm.sh: no OVMF found; set OVMF_CODE and OVMF_VARS" >&2; exit 1; }
[ -e "$state/OVMF_VARS.fd" ] || cp "$vars" "$state/OVMF_VARS.fd"

if [ -w /dev/kvm ]; then
  machine=q35,accel=kvm; cpu=host
else
  machine=q35; cpu=IvyBridge,vendor=GenuineIntel  # PureDarwin's runner's choice without KVM
fi

echo "run-vm.sh: host udp/$udp -> node udp/$node_port; serial console below (ctrl-a x quits)"
exec qemu-system-x86_64 \
  -machine "$machine" -cpu "$cpu" -smp "${POSTERN_VM_SMP:-2}" -m "${POSTERN_VM_MEMORY:-2048}" \
  -vga std -display "${POSTERN_VM_DISPLAY:-none}" \
  -fw_cfg name=opt/ovmf/X-PciMmio64Mb,string=2048 \
  -drive "if=pflash,format=raw,unit=0,readonly=on,file=$code" \
  -drive "if=pflash,format=raw,unit=1,file=$state/OVMF_VARS.fd" \
  -device virtio-net,netdev=net0 \
  -netdev "user,id=net0,hostfwd=udp::$udp-:$node_port" \
  -device qemu-xhci,id=xhci -device usb-kbd,bus=xhci.0 \
  -device ich9-ahci,id=sata \
  -drive "if=none,id=system,file=$disk,format=raw,cache=writeback" \
  -device ide-hd,bus=sata.0,drive=system \
  -serial mon:stdio \
  "$@"
