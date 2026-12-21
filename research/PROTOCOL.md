# PROTOCOL — Akko 5075 V5 TMR (Rongyuan RY5088)

## Транспорт (подтверждён на живом железе 2026-12-21)
- USB `38ee:0001` "Akko Keyboard", 3 интерфейса, все IN-эндпоинты 64B @1ms (8K family).
- **Config-канал = interface 2 / hidraw2**: usage page 0xFFFF, usage 0x02,
  FEATURE report **без report ID, ровно 64 байта** (data 0x81-0x3F... = 64).
  - отправка: `ioctl(HIDIOCSFEATURE, buf64)` — buffer 64, БЕЗ id-байта;
  - ответ:    `ioctl(HIDIOCGFEATURE, buf65)` — buf[0]=0, buf[1..64]=данные.
    (GET с 64 байтами → EOVERFLOW; только 65!)
- hidraw0 — boot keyboard; hidraw1 — composite (consumer/мышь) + вендорный
  input report ID 0x05 (31 байт, usage 0xFFFF/0x01) — кандидат на live-ход клавиш (ещё не подтверждён).

## Идентификация
- Запрос: `[0]=0x8F (GET_INFOR), [7]=checksum(BIT7)`.
- Ответ (64B): `[0]=0x8F`, `[1..4]=u32le model_id`, далее версия/прочее.
- **Наш capture**: sent `8f00000000000070` → resp `00 8f d80e0000 00000000 12 05 00...`
  model_id = 0x0ED8 = **3800** = `ry5088_akko_5075_us_tmr_3m_8k_8k_ry1049es` ("5075 V5 HE TMR").
- bytes[10..11] = 0x12 0x05 — вероятно версия прошивки (18.5?) — уточнить.

## Чексуммы (из web-драйвера Rongyuan; CheckSumType BIT7=0, BIT8=1, NONE=2)
BIT7: d[7] = 0xFF - sum(d[0..6]); BIT8: d[8] = 0xFF - sum(d[0..7]).
Web-драйвер шлёт BIT7 для GET-команд (подтверждено GET_INFOR: d[7]=0x70).

## Команды (выдержка; полная таблица 133 команды в таблице ниже)
SET (even) / GET (=SET|0x80 или +0x80):
0x02 RESET, 0x05 PROFILE, 0x06 KBOPTION, 0x07 LEDPARAM, 0x08 SLEDPARAM,
0x09 KEYMATRIX, 0x0A KEYENABLE, 0x0B MACRO, 0x0C USERPIC, 0x10 FN,
0x11 DEBOUNCE, 0x12 SLEEPTIME, 0x13 KEYMATRIX_SIMPLE, 0x15 FN_SIMPLE,
0x16 MACRO_SIMPLE,
**магнитные**: 0x1A MAGNETISM_MODE, 0x1B MAGNETISM_REPOR(T), 0x1C MAGNETISM_CAL,
0x1D KEY_MAGNETISM_MODE, 0x1E MAGNETISM_CAL(MAX), 0x1F MAGNETISM_FAST,
0x65 MAGNETISM_BY_ARR; GET: 0x9C CAL, 0x9D KEY_MAGNETISM_MODE, 0x9E CALMAX,
0x9F FAST, 0xE5 MAGNETISM_BY_ARR.
**bootloader/OTA**: 0x30 OLED_BOOT, 0x31 OLED_BOOTSTART, 0x40 MLED_BOOTLOADER,
0x43 NORDIC_BOOT, 0x44 NORDIC_BOOTSTART, 0x7F SET_BOOTLOADER; GET 0xC3/0xC4/0xC5 NORDIC_*.
Полная таблица: research/commands.tsv (133).

## Команда-конструктор паттерн (из web-драйвера)
1. buf = alloc(64); buf[0]=CMD; поля u8/u16le по офсетам;
2. sendFeature(buf, checksum=BIT7|BIT8|NONE);
3. readRawFeatureCmd(100) — перечитать до непустого ответа (retry до 10 раз),
   ответы-дубли отбрасывать (как в akko-cloud для 2.4G).

## Артефакты
- research/webdrivers/ry/main.pretty.js — полный web-драйвер Rongyuan (читаемый);
  константы FEA_CMD_* в строках ~571939-572072; построители команд вокруг них.
- research/akko-cloud-v4/app — десктоп Akko Cloud v4 (grpc-web :3814, Rust-хелпер common_hid_rs).
- hid_desc_raw.txt, akko_fp.txt — дескрипторы.

## Следующие шаги (этап 0)
- [ ] Дамп GET_* (0x82 profile, 0x89 keymatrix, 0x9D key magnetism) — read-only, безопасно.
- [ ] Реверс формата MAGNETISM_BY_ARR (0x65/0xE5) — как упакованы per-key RT-параметры (0.005 шаг).
- [ ] input report 0x05: включить live-ход.
- [ ] OTA: разбор 0x7F/0x30/0x31 + iot_manager (sled db, "HID Update Filters").
