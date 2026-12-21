#!/bin/bash
# setup-udev.sh — разовая настройка доступа к Akko 5075 V5 TMR (38ee:0001) на Linux.
# Нужно для дампа HID-дескрипторов и для конфигурации (нативный/WebHID драйвер).
# Запуск:  sudo ./setup-udev.sh
set -euo pipefail
RULE=/etc/udev/rules.d/99-akko-v5-tmr.rules
cat > "$RULE" <<'R'
# Akko 5075 V5 TMR (38ee:0001) — доступ к hidraw/USB для конфигурации (WebHID/native)
SUBSYSTEM=="usb", ATTRS{idVendor}=="38ee", ATTRS{idProduct}=="0001", MODE="0666", GROUP="plugdev"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="38ee", ATTRS{idProduct}=="0001", MODE="0666", GROUP="plugdev"
R
udevadm control --reload-rules
udevadm trigger --subsystem-match=usb --action=change 2>/dev/null || true
echo "OK: правило записано в $RULE"
echo ">>> Переткни USB-кабель клавиатуры (для пересоздания hidraw-узлов) и запусти:"
echo "    ls -l /dev/hidraw* ; usbhid-dump -ed -d 38EE:0001"
