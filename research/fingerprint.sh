#!/bin/bash
# fingerprint.sh — снять отпечаток Akko 5075 V5 TMR на машине с клавиатурой (ноутбук).
# Запуск: ./fingerprint.sh > akko_fp.txt  (sudo не нужен, кроме случаев ниже)
# Прислать akko_fp.txt обратно на сервер (scp/cat).
set -u
echo "== date: $(date -Is)  host: $(hostname)"

echo; echo "== lsusb =="
lsusb 2>&1

echo; echo "== hidraw devices (sysfs) =="
for d in /sys/class/hidraw/hidraw*; do
  [ -e "$d" ] || continue
  dev=$(readlink -f "$d/device")
  echo "$(basename $d): vendor=$(cat $dev/../idVendor 2>/dev/null) product=$(cat $dev/../idProduct 2>/dev/null) name='$(cat $dev/device/name 2>/dev/null || cat $dev/../../product 2>/dev/null)'"
done

echo; echo "== usb descriptors of non-root-hub devices =="
if command -v lsusb >/dev/null; then
  # полные дескрипторы требуют root: раскомментируется автоматически при sudo
  for vidpid in $(lsusb | awk '{print $6}' | grep -v -E '^(1d6b|8087|04f2|04ca|8086|0e8d)'); do
    echo "-- $vidpid"
    lsusb -v -d "$vidpid" 2>/dev/null | grep -E 'idVendor|idProduct|iProduct|iManufacturer|bInterfaceClass|bLength.bDescriptorType.*Report|Usage Page|Usage$' | head -25
  done
fi

echo; echo "== usbhid-dump (HID report descriptors) =="
command -v usbhid-dump >/dev/null && usbhid-dump -ed 2>&1 | head -120 || echo "usbhid-dump not installed (apt install usbhid-dump / pacman -S usbhid-dump)"

echo; echo "== recent kernel usb events =="
(dmesg --ctime 2>/dev/null || sudo dmesg --ctime 2>/dev/null) | grep -iE 'usb|hid' | tail -25

echo; echo "== input devices =="
grep -E '^Name|^Sysfs' /proc/bus/input/devices 2>/dev/null | tail -20

echo; echo "== bt devices (если клавиатура в BT режиме) =="
command -v bluetoothctl >/dev/null && timeout 5 bluetoothctl devices 2>&1 || true
