# Заметки разработки — akko-webdriver

Веб-драйвер (WebHID) для конфигурирования клавиатуры **Akko 5075 V5 TMR**
(магнитные TMR-переключатели, RT 0.005 мм, 8K polling, wired/2.4G/BT tri-mode).
Ближайший аналог: https://github.com/Ifty-Rahman/akko-cloud (чистый HTML/JS, WebHID, Cloudflare Pages).

## Цель
Полноценная веб-конфигурация клавиатуры: keymap, RT/actuation per-key, SOCD,
макросы, подсветка, системные настройки — из браузера (Chromium, WebHID), без установки софта.

## Ключевые факты (проверено в вебе, 2026-12)
- Официальный софт для 5075 V5 TMR: **Akko Cloud Driver v4** (Win/macOS, v372.2.35;
  в списке поддерживаемых прямо указан «5075 V5 TMR/HE»). Также «Akko Hub» v5.32 (Win) — тоже 5075 V5.
- Официальные **веб-драйверы Akko уже существуют** (платформа ODM, их можно читать как источник протокола):
  - https://demo.hubx.pro/keyboard/ — **TAC75 HE (магнитная!) Web Driver** — самый близкий аналог нашей задачи;
  - https://akko.rongyuan.tech/akko_web_driver/index.html — web app для старых Akko;
  - https://monsgeek.rongyuan.tech/ — MonsGeek (тот же ODM);
  - https://driver.akkogear.com/#/ — мыши Dash.
- Мануал 5075 V5 HE/TMR (картинки, текст не извлекается): https://file.akkogear.com/5075_V5_HE_TMR.pdf
- 5087 V5 HE TMR мануал: https://file.akkogear.com/5087V5_HE_TMR_User_Manual.pdf
- Спецификация: https://baike.baidu.com/en/item/AKKO_5075_V5_TMR... — wired single-8K и tri-mode (BT, 2.4G, 10000 мАч) версии; скан 128 кГц; RT шаг 0.005 мм; свитчи Kaihua Aurora / Prism.
- akko-cloud (референс-репо): протокол PC75B — feature reports 64 байт, команды 0x04–0x92, handshake 0x8F GET_INFOR, отдельный handshake для 2.4G-приёмника (FD/FB/FC). Docs: docs/PROTOCOL.md.
- WebHID: только Chromium-браузеры; на Linux нужны udev-правила (Arch, см. research/setup-udev.sh).
- Клавиатура сейчас НЕ подключена к машине (lsusb пуст по ней) — RE протокола требует физического подключения.
- **Расположение железа**: клавиатура проводом воткнута в ноутбук, там же открыт
  Chromium. Все операции с железом (lsusb, usbhid-dump, usbmon, тесты WebHID в
  браузере) делаются на этой машине; там же идут dev и сборка. Опыты без железа —
  headless и на `?demo=1`. Скрипт съёма отпечатка: research/fingerprint.sh.

## Как устроен процесс
- Сайт на GitHub Pages публикуется CI на каждый push в `master` (job `deploy`),
  отдельного шага «обновить сайт» нет: слил изменение в `master` - Pages подтянулся сам.
- Вкладку «Прошивка» не трогать и не тестировать: она меняет загрузчик main MCU, а цена
  ошибки - клавиатура. UI-проверки идут на `?demo=1`, логика - на unit-тестах.

## Решения
- Железо: **tri-mode** версия, готов подключать по USB-кабелю для RE и проверки.
- Scope v1: **полный паритет с Akko Cloud v4, включая firmware update** (FW — последним этапом, двойные подтверждения в UI).
- Стек: **TypeScript + Vite, без UI-фреймворка**; тесты vitest; WebHID (Chromium, localhost/https).
- Дизайн: **тёмный геймерский дашборд в духе Wooting Hub**; SVG-модель клавиатуры с живым per-key ходом/точкой срабатывания — центр интерфейса; дизайн-токены.
- Доставка: сразу с **деплоем на GitHub/Cloudflare Pages** (CI, публичный https-URL).
- Целевая платформа: Linux (Arch) — документированный udev-файл (референс akko-cloud `70-akko-keyboard.rules`).

## Стратегия RE протокола (по убыванию отдачи)
1. Разобрать JS-бандлы официальных веб-драйверов ODM: demo.hubx.pro/keyboard (TAC75 HE — магнитная!), akko.rongyuan.tech, monsgeek.rongyuan.tech.
2. Распаковать Akko Cloud v4 (Electron, asar): Akko_Cloud_v4_setup_372.2.35_WIN20260920.zip — строк протокола достаточно, бинарь не запускаем; нужен для OTA.
3. Живая клавиатура кабелем: VID:PID, HID-дескрипторы (hidrdump), usbmon-сниффинг трафика официального веб-драйвера из Chrome.
4. Прогнать официальный веб-драйвер (hubx/rongyuan) против своей клавиатуры — если видит 5075 V5 TMR, протокол почти гарантированно общий.

## Риски
- Протокол TMR не опубликован; JS может быть обфусцирован → запасной путь usbmon-сниффинг.
- Firmware OTA может требовать сервер Akko (эндпоинты из asar/трафика); риск кирпича → двойное подтверждение, показ версии, recovery.
- BT из WebHID скорее всего недоступен → конфигурация только wired/2.4G (у PC75B для 2.4G отдельный handshake приёмника FD/FB/FC).
- Публичный деплой = ответственность перед другими владельцами (лицензия, дисклеймер, бэкап конфига перед записью).

- **Akko Cloud v4 распакован и лежит в research/akko-cloud-v4/app** (из win-инсталлятора 372.2.35, NSIS→app-32.7z, resources/app БЕЗ asar — читаемый JS).
- Архитектура официального софта: Electron (React) + нативный Rust-менеджер HID (`iot_manager/iot_manager_rs.exe`, `common_hid_rs.exe`), связь через grpc-web protobuf (`proto.driver.SendMsg{devicepath,msg(b64),checksumtype}`).
- **Твоя модель в базе устройств**: `name:"ry5088_akko_5075_us_tmr_3m_8k_8k_ry1049es"`, **id 3800, vid 0x3151, pid 0x5030**, magnetism:true, layer:4 (fnSysLayer win:2,mac:2), ход 0.1–3.3 мм шаг 0.001, knob (громкость), свитчи:极光/星芒/星引力/星耀/冠泰(赤曜)/棱镜/механика.
- Платформа — **Rongyuan RY5088/RY1049** (тот же вендор чипа, что у MonsGeek/akko.rongyuan.tech, не AULA/hubx!). variants: us/uk tmr, v5 he (не-TMR) и др.
- Файлы: прошивки/OTA ищутся в dist/js (150 МБ чанков, index.291e3a00.js — главная база девайсов).

- **Протокол НЕ в JS-слое приложения**: JS шлёт `proto.driver.SendMsg{devicepath, msg(base64), checksumtype, dangledevtype}` по grpc-web на локальный Rust-менеджер (`iot_manager/common_hid_rs.exe`, `iot_manager_rs.exe`) — он и пишет байты в HID.
  В `APPVersion.json` есть `WebIOTVersion/WebIotManagerVersion` → веб-версии страниц Akko скачивают/поднимают **локальный helper** (web-страница 2 KB = загрузчик). Значит официальный протокол живёт в Rust-бинаре и/или виден на шине HID.
  => Источники протокола, по надёжности: (1) live-захват usbmon при работе официального софта/веб-драйвера на ноутбуке; (2) разбор `common_hid_rs.exe` (strings/RE); (3) разбор JS-обёрток команд (команды и их поля видны в dist/js: liftTravel, triggerMode и т.п.).
- **РЕШЕНИЕ (2026-12-24): клавиатура подключается напрямую к ноутбуку** — страница
  открывается с GitHub Pages, соединение идёт обычным WebHID. HID-мост остаётся опцией
  `?bridge=1` на случай «клавиатура воткнута в другую машину», опыты на машине без
  железа — headless и `?demo=1`.
- **ЖИВОЙ ЗОНД ПРОЙДЕН (2026-12-21)**: GET_INFOR 0x8F через hidraw2 → ответ с **model id 3800** (0xED8). Транспорт: SET=ioctl HIDIOCSFEATURE 64B без ID; GET=HIDIOCGFEATURE **65B** (64 → EOVERFLOW). Чексумма BIT7 подтверждена.
- Перенос: в git — только код/доки (research/ тяжёлый: 153 МБ app + 167 МБ загрузка, в .gitignore); на ноутбуке `dl_akko.sh` скачает инсталлятор сам, `fingerprint.sh` снимет отпечаток.
- Незакрытая нитка: grep 'WebIOT' в dist/js/index.291e3a00.js (прерван) — узнать URL/имена web-helper'ов и localhost-порт gRPC.

- **ЖЕЛЕЗО НАЙДЕНА И ОПИСАНА (сервер, wired, режим W)**: VID:PID **38ee:0001** ("Akko Keyboard", USB HS 480M, 496mA), 3 HID-интерфейса:
  - if0/hidraw0 — boot keyboard (стандартный);
  - if1/hidraw1 — consumer/мышь + вендорный **input report ID 0x05, 31 байт** (usage page 0xFFFF usage 0x01) — вероятно live-ход клавиш;
  - if2/hidraw2 — **config-канал: usage page 0xFFFF usage 0x02, FEATURE report без ID, ровно 64 байта** — формат протокола Akko Cloud.
- **VID 0x38EE = Rongyuan RY5088-платформа** (в базе 14574 = 0x38EE); у множества моделей `pid:1` — **идентификация модели идёт не по USB PID, а по внутреннему `id` (твоя — 3800) через команду GET_INFOR (0x8F, как в akko-cloud)**. Расхождение с `vid:0x3151,pid:0x5030` из id3800 — тот же продукт в ином режиме/ревизии.
- udev-правило `/etc/udev/rules.d/99-akko-v5-tmr.rules` для 38ee:0001 установлено (hidraw 0666, группа plugdev); ре-enumerate без перетыкания: `echo 3-13 | sudo tee /sys/bus/usb/drivers/usb/{unbind,bind}`.
- Дампы дескрипторов: research/hid_desc_raw.txt, akko_fp.txt.

## Этап 1 сделан (2026-12-21)
- Стек: pnpm + vite6 + vitest3 + typescript-eslint8; node22. `pnpm test/lint/build` все =0.
- `src/protocol/{commands,checksum,transport,client}.ts`, `src/device/mock.ts`, `src/types/webhid.d.ts`.
- Тесты (tests/) грузят research/captures/*.hex как fixtures; MockTransport проигрывает их.
- ВАЖНО (подтверждено captures): GET-ответ эхо-кастоманда d[0]; короткий ответ несёт ЧКЗ в d[7],
  НО LEDPARAM/MAGNETISM_BY_ARR — нет (там данные). Проверять ЧКЗ ответа только на известных лэйаутах.
- WebHID не проверен вживую в браузере (нет GUI-хрома на сервере) — проверить на этапе 2 (receiveReport/getFeatureReport).
- scripts/probe.py: read-only CLI (udev-правило уже стоит).

## Этап 1.1: магнитные per-key READ (2026-12-21)
- GET_MAGNETISM_BY_ARR 0xE5 [cmd,param,1,page] BIT7 → ответ чистые u16le×32 (0.005мм).
  Дефолты железа: актуация 400(2.00мм), RT 20(0.10мм), SNAP 0xffff. Векторы MAG_*.hex, тесты 11/11.
- GET_KEYMATRIX [0x89,profile,page] отвечает только заголовком-эхо (данные нули) — лэйаут ответа
  НЕ раскрыт; для keymap-редактора выяснять на этапе 2 (SET+diff-read), НЕ заявлять рабочим.
- Запись (SET 0x65) НЕ реализована: layout в ry/main.pretty.js ~402279, разобрать до первой записи.

## Этап 1.2: магнитные per-key WRITE + версия (2026-12-22)
- ВЕРСИЯ РАСКРЫТА из official кода (295b1b1f.js get磁轴行程步进倍数 + getUSBVersion):
  fwVersion = d[7] | d[8]<<8 GET_INFOR = 1298 у нашей; шаг-множитель: <768→10, 768..1279→100,
  ≥1280→200 → wire-единица = 1/множитель мм. 1298→200→0.005 мм. 400 raw = 2.00 UI × 200.
  Единица 0.005 ПОДТВЕРЖДЕНА: official-формула + live round-trip (записали 21→прочитали 21→откат 20).
  src/protocol/client.ts: magnetStepMultiplier/magnetRawToMm/magnetMmToRaw; getInfo.fwVersion.
- SET_MAGNETISM_BY_ARR 0x65 формат (ПОДТВЕРЖДЁН ЖИВОМ, round-trip 2026-12-22):
  кадр 64B = [65,param,1,page,last,0,0,CKZ(BIT7)] + 56B u16le×28; byte offset=page*56.
  WRITE-страница=28 слотов (56B), READ-страница=32 слота (64B) — адресация записи байтовая,
  write-окна ПЕРЕКРЫВАЮТ read-окна; писать можно только выровненными 28-слотовыми чанками
  от слота 0 (официалы всегда пишут весь массив с байта 0). last=1 на последнем кадре батча.
- Поведение deвайса при неверном SET: молча отвергает (storage не меняется), не brick. Опасны
  только bootloader/OTA (0x7F/0x43/0x30/0x31), не магнитные параметры.
- ОТЛАДОЧНЫЙ УРОК: после SET deвайс не шлёт ответ; читать GET надо только после drain()
  буфера (select+чтение до EAGAIN), иначе ловишь устаревшие/эхо ответы (ложные «повреждения»,
  741=0x02E5 было эхом запроса). Реального повреждения не было.
- Клиент: AkkoClient.setMagnetismChunk (1 чанк=28 слотов, BIT7) + setMagnetismSlots (diff-write
  только изменённых чанков) + MagnetismMockTransport (побайтовой эмулятор write/read-семантики).
  Тесты 15/15; полный откат сверен с RT_TRIGGER_SNAP.json побайтово.
- Состояние железа = дефолт (RT param2 восстановлен 20 везде). ПЕРЕЗАПУСК клавы не нужен.

## Этап 2.1: WebHID-транспорт + UI подключения (2026-12-22, живёт браузерной проверки)
- Report descriptors распарсены из sysfs (/sys/class/hidraw/hidrawN/device/report_descriptor):
  hidraw2 (рабочий) = usagePage 0xFFFF usage 0x02, ОДИН feature-репорт 64B, БЕЗ report ID,
  input-репортов НЕТ. hidraw1 содержит vendor input usage 0x01 (ID 5, 31B) — не трогать.
- ПРАВИЛЬНЫЙ WebHID: sendFeatureReport(0, 64B) + getFeatureReport(0, 64) — это SET/GET_REPORT
  (=HIDIOCS/GFEATURE как в probe.py). receiveReport() (input) тут НИКОГДА не сработает.
  Транспорт переписан: pickVendorCollection (0xFFFF + feature>=64), fromDevice авто-open,
  reconnect() через getDevices (без пиккера), readFeature защищён от 65B ID-префикса.
- Фильтр AKKO_FILTERS: 38ee:0001 (live wired) + 3151:5030 (official DB alt-mode).
- UI: index.html токены + card device info (model/fwVersion/battery/profile) + diag-панель
  LoggingTransport (hex всех кадров) — первый браузерный запуск = верификация транспорта.
- Тесты: фейковый HIDDevice на реальной таблице коллекций — 19/19, tsc/lint/build 0.
- ВАЖНО: WebHID видит только USB той машины, где открыт Chrome. Браузерный прогон
  делают на машине с воткнутой клавиатурой (pnpm dev + Chrome, localhost WebHID
  разрешает).
  Для другой машины нужно своё udev-правило 99-akko-v5-tmr.rules (группа plugdev, hidraw 0666).
- Окружение тестов (2026-12-22): не каждый Chromium годится для этой страницы - в
  встроенных вебвью WebHID бывает неполный: пикер эмулируется (device выбран, TX кадр
  ушёл), но sendFeatureReport отдаёт NotAllowedError (feature-reports не реализованы),
  а у коллекций нет reportInfos/reportIds. Нужен обычный Chrome/Edge ≥110 на машине с
  воткнутой клавиатурой (при необходимости - tunnel ssh -L 5173). Код до записи доходил
  корректно (TX 8f… GET_INFOR). Поля reportInfos/reportIds теперь опциональны в
  транспорте (защита), стек ошибки печатается в diag-панель.
- КЛЮЧЕВОЙ ФАКТ API (ENV-fingerprint на Chromium 159/Mac, 2026-12-22): реальные методы
  HIDDevice = open/close/forget/sendReport/sendFeatureReport/**receiveFeatureReport**/oninputreport.
  'getFeatureReport' НЕ СУЩЕСТВУЕТ в этом API, а код, который на него рассчитывал, из-за неё падали все прогоны.
  readFeature: receiveFeatureReport(reportId, reportSize) — основной путь (коммит 1bed20b).
  Safari/WebKit и встроенные вебвью, вероятно, тоже работают через него (у Safari write проходил).
  Яндекс-браузер (старый Chromium) НЕ отдаёт коллекцию ffff:2 — бесполезен.
  Fingerprint DEVPROTO=[...] печатается строкой ENV в diag — всегда смотреть первым делом.
- HEADLESS-AUTOMATION ВЫВОД (2026-12-22, ~20 прогонов puppeteer@26 + chrome160/headless-shell):
  Chrome ДЕВАЙС ВИДИТ (chrome://device-log: "HID device detected: vendorId=14574" x3, hidraw-пути),
  но requestDevice-chooser не автоматизируется: new-headless — promise PENDING вечно (ни CDP
  DeviceAccess события, ни histogram chooser); headless-shell — requestDevice резолвится [];
  не помогли: headed+xvfb (окно есть — chooser не показан), page-level DeviceAccess.enable,
  --test-type, Browser.grantPermissions(hid — unknown type), policy WebHidAllowDevicesForUrls
  (--policy-file-for-testing), seed Preferences hid-guard=ALLOW и hid-chooser-data (схема
  name/vendor-id/product-id/guid из hid_chooser_context.cc). ИТОГ: полный транспорт проверяют
  только настоящим desktop Chrome с живым окном; scripts/hid-probe.mjs — точка входа при возврате
  к теме (может, поможет новый Chrome/CDP).
- UI-ФИХА: load-time НИКОГДА не зовёт requestDevice (без gesture вешает очередь chooser-ов
  на весь профиль-сессию); только reconnect() через getDevices, пикер — по клику.

## Этап 2.2: карта слотов + редактор per-key RT (2026-12-23)
- КАРТА СЛОТОВ РЕШЕНА ИЗ ИСХОДНИКОВ: индекс магнитного массива = raw-индекс квада
  в defaultMatrix класса **J8** (research/akko-cloud-v4/app/dist/js/ca6eb213.js, кейс
  `case"ry5088_akko_5075_us_tmr_3m_8k_8k_ry1049es":return new J8`). Официалы: l=new
  Array(128), l[findIndexInDefaultMatrix(original,index)]=n (0b4a2403.js: slot=s/4,
  т.е. СЫРОЙ индекс квада, НЕ сжатый порядок), пустые квады в прошивку уходят НУЛЯМИ,
  write-страниц ceil(128*2/56)=5. ПОРЯДОК — СТОЛБЦАМИ МАТРИЦЫ (Esc,`,Tab,Caps,LShift,
  LCtrl,F1,D1,Q,A,...), НЕ row-major — первая наивная догадка «n1=keyLayout=порядок
  слотов» была НЕВЕРНА (n1 — только UI-порядок подписей).
- Квад = 4 байта [p0,p1,p2,p3]: [0,0,usage,0]=kbd usage; [3,0,233/234,0]=VolumeUp/Down
  (consumer, повороты ноба); [10,14,0,0]=нажатие ноба (键盘亮度3); [13,2,1/2,0]=
  LEDBIRINC/DEC. Всего 87 addressable слотов, пустые: 10,23,29,35,47,53,75,84,93..95,98..127.
  Якоря: Escape=0, Q=8, Space=41, Fn=65, F12=72, Del=78, Enter=81, RArrow=89, VolUp=90,
  KnobPress=92, LED±=96/97.
- usage→keycode: из собственных {code,value,x,y,w,h}-таблиц index.291e3a00.js; геометрия
  клавиш — SVG-компонент 4791d641.js (<g id="#Keycode"><rect/>; knob — <circle id="Knob">).
  Итог: src/device/keymap.json (87 записей: slot,key,usage,knob,x,y,w,h,label),
  генератор scripts/extract-keymap.py — воспроизводимо.
- UI (этап 2.2b): дашборд вместо страницы подключения — header (chips model/fw/profile/
  battery + статус + connect), SVG-клавиатура из keymap.json (клик → выбор, окраска кап
  по актуации: короткая=accent #7c5cff → длинная=слейт; значение мм в углу капа),
  редактор: слайдеры актуация/отпускание (0.10–3.30 шаг 0.005) + RT вниз/вверх
  (0.01–0.50), «Применить» (diff-write страниц через setMagnetismSlots) и «На все
  клавиши»; после записи read-back сверка (несовпадение = бросок в msg).
  src/ui/{model,keyboard,editor}.ts + tests/model.test.ts (якоря карты, clamp, цвета,
  changedWritePages). 28/28, tsc/lint/build 0. resolveJsonModule включён в tsconfig.
- Не проверено в браузере (2.2c): чтение 4 параметров с железа + применение. Ждём
  прогона в Chromium на машине с клавиатурой (tunnel 5173/5174).
- ЖИВЬЕ ПОДТВЕРЖДЕНО (2026-12-23, Chromium/Mac): чтение — «Подключено», все 4 параметра,
  якорь слот 80 = \| usage 0x31, raw 400/400/20/20 == снапшот. Запись — «Применить» на \
  (актуация), «по ощущениям раньше нажимается», возврат ок. Фиксы по гону: удалён
  мёртвый $('workspace') (TypeError 'hidden'), в output слайдеров добавлен raw,
  подпись ноба 'Knob'. Добавлена кнопка «Сброс» (клавиша → 2.00/2.00/0.10/0.10,
  тот же diff+read-back путь). ЭТАП 2.2 ЗАКРЫТ.

## Этап 2.3: SOCD / Snap-пары (2026-12-23)
- Реверс из Akko Cloud (295b1b1f.js): setSnapKeySimple пишет 4 simple-кадра: keymode[A]=snap|fire<<7,
  keymode[B]=..., snap[A]=B, snap[B]=A (last=1 на последнем). SIMPLE-режим 0x65:
  [65,param,MODE=0,SLOT,LAST,...bytes] (MODE=0 — одиночный слот, MODE=1 — страничный
  режим для travel). Ширина: keymode=1Б, travel=2Б (u16le), snap=1Б (партнёр≤127).
- KEYMODE(7)=1 БАЙТ/СЛОТ (не u16!): _getMulitMagnetismCMD(7,2)=2 стр=128Б, t[slot] прямо.
  Modes: 0 normal,2 dks,3 mt,4 tgl_hold,5 tgl_dots,7 snap; bit7=fire.
- Распад = keymode→0 на оба (snap-байты не трогаем, режим ими управляет — как официалы).
- Клиент: getMagnetismBytes, setMagnetismSlotSimple, getKeyModes/getSnapMap/listSnapPairs,
  setSnapPair/clearSnapPair (оба с read-back верификацией, бросок при расхождении).
  KeyMode константа.
- MOCK width-aware: keymode 1Б/слот, travel/snap u16; simple-write (mode0) пишем по slot*width.
  ВАЖНО фикс clients: все GET magnetism с acceptZero (пустые слоты реально нулевые, ретрай
  «не ответил» был ложным — 6 тестов падали «device did not answer 0xe5»).
- UI: панель SOCD (src/ui/socd.ts) — «Создать пару» → клик A → клик B (binding с верификацией),
  список пар + «Убрать». view.setMarked — зелёный контур на snap-клавишах.
  main.ts: state.pairs, listSnapPairs при коннекте. 34/34 теста, tsc/lint/build 0.
- Не проверено живьём: bind/unbind пары на железе (bridge/Chromium). Прогон: создать A/D,
  убрать, перечитать.

## Этап 2.4: подсветка (2026-12-23)
- Кодек src/protocol/light.ts — зеркало get/setLightSetting базового класса.
  GET 0x87 (данные с байта1, без ЧКЗ) / SET 0x07 (**BIT8** чексума, байт[8]).
  25 эффектов LIGHTLIST. byte4=option<<4|mode: mode6=DAZZLE/7=NORMAL→RGB как есть;
  mode0..5→цвет = COMMONCOLOR[mode] (0 red,1 green,2 blue,3 0xFF5500,4 0x7700FF,5 0xFFFF00).
  Белый на проводе 0xFAFFFA (16449530) ⇄ 0xFFFFFF в UI. MusicFollow: dazzle=mode0.
  LightUserPicture: byte4=option<<4, RGB байты = 0/200/200.
- User picture GET 0x8c [0,page] ×6 = RGB по 3 байта/слот (getLightPicBytes, acceptZero).
  Запись 0x0c и per-key окраска SVG — ещё не сделаны.
- UI панель #light (src/ui/light.ts): select эффекта (русские подписи), слайдеры
  скорости/яркости, color input, dazzle-чекбокс, Применить (после записи перечитывает
  и показывает что реально сохранилось). main: state.light, getLightSetting при connect.
- Live capture GET_LEDPARAM.hex декодирован и закреплён тестом. 44/44, tsc/lint/build 0.
- НЕ проверено живьём: смена эффекта/цвета на железе (write виден — хороший кенди-тест).

## Этап 2.5: per-key RGB (2026-12-23)
- Запись user picture 0x0c (официальный _setLightPic): заголовок [0c,0,len&0xff,len>>8,page]
  (len=384=128×3 → байты 80 01) + 56B с байта 8, 7 кадров (7*56≥384), BIT7, БЕЗ last-флага.
  Клиент setLightPicBytes + read-back всего стора. getLightPicBytes (0x8c [0,page]×6) был.
- Mock: picture-стор (0x0c пишем page=data[4], 0x8c читаем page=data[2]).
- UI: view.setColorMode('travel'|'picture') + setColors(map slot→rgb); тумблер в шапке
  🌡 Ход / 🎨 Картинка; color-picker + «Записать» в редакторе клавиши (getPicColor/applyPicColor
  хуки; чистый colorRow для клавиш с usage!=null). state.pic (128*3), читается при connect.
- 47/47 тестов, tsc/lint/build 0. НЕ проверено живьём (смена цвета + картинка на железе,
  эффект должен быть LightUserPicture чтобы было видно).

## Этап 2.6: СЕМЕЙНЫЙ FIX подсветки (2026-12-23, важно!)
- Цепочка J8(3800): `J8 → i (ca6eb213) → t (295b1b1f)` — НЕ базовый 0b4a2403!
  Светлые методы не переопределены в i/J8, константы — да.
- Истинные константы: MAXSPEED=**4** (унаследован от t; i его НЕ переопределяет —
  MAXSPEED=3 есть только у `u0 extends i` (ry5088_k0026), это другой класс,
  и раньше он ошибочно приписывался J8: скорость уезжала на единицу),
  DAZZLE=**7**, NORMAL=**8**, LightList t —
  **26 эффектов** (UserPicture=13, MusicFollow3=20, ScreenColor=21, MusicFollow2=22,
  UserColor=25), COMMONCOLOR i: 0 red,1 green,2 blue,3 0xFFCC00,4 0x7700FF,5 0xFFFF00,6 white.
- lightLayout 3800 = `ge`: 23 эффекта UI-порядка, яркость 0..4, maxSpeed 4 (0 для
  AlwaysOn/UserPicture/ScreenColor), русские опции (Змейка Зигзаг/Петля, Волна
  null/null/Вниз/Вверх, Калейдоскоп наружу/внутрь, Кольца против/по ч.с., Фейерверк
  вправо/влево, UserPicture схемы 1..5, MusicFollow2 upright/separate/intersect).
  MusicFollow3/UserColor в UI модели нет. normalizeLightOption → первый валидный.
- Picture формат семейства: GET `[8c,layer,255,page]`×6; SET `[0c,layer,255,page,
  size,hi]`+56B@8 ×7, size=56 кроме page6=42/hi=1 (зашитые 378B — байты 378..383
  недоступны записи!). Мой прежний формат [0c,0,lenLo,lenHi,page] был от base — исправлено.
- Карточка 3800: travel max **3.4** (было 3.3), firePress/Lift 0.005..2.5 (RT_MAX был 0.5!),
  sleep 60..3600, deep 600..3600, knob=громкость. → model.ts обновлён.
- light.ts переписан (LIGHT_LAYOUT + MAXSPEED=3 + режимы 7/8), ui/light.ts на LIGHT_LAYOUT
  (опции эффектов, пер-effect maxSpeed), клиент picture на семейный формат, mock page
  GET=[3]/размер write. 47/47, capture-тест: speed=1 (3-2), зелёный из COMMONCOLOR[1].
- УРОК: зеркалить методы надо с РЕАЛЬНОЙ цепочки наследования модели, base-класс
  0b4a2403 — другое семейство (у него 25 эффектов, MAXSPEED 4, DAZZLE 6/NORMAL 7).

## Этап 2.7: Системные настройки (2026-12-23)
- KBOPTION (SET 0x06 / GET 0x86): GET[1]=system(win/mac/ios/android), [2]=fnIndex,
  [3]=win-lock, [4]=RTStab raw (>5→0, иначе ×25мс), [5]=WASD↔стрелки. SET[2,3,4,5]=
  fn,lock,rtStab/25,wasd — system НЕ пишет. getKbOption/setKbOption (read-back).
- SLEEP (SET 0x12 / GET 0x92): u16le на 8/10/12/14 = time_bt,time_24,deep_bt,deep_24 (сек).
  getSleepTime/setSleepTime (объект SleepTime, read-back). Старый getSleepTime
  возвращал Uint8Array — заменён.
- REPORT (SET 0x03 / GET 0x83): enum 0..6 = 8000..125 Гц. **GET_BATTERY 0x83 был
  ошибкой** — семейства НЕ имеет getBattery; 0x83 = GET_REPORT. getBattery удалён,
  getReportRate/setReportRate (setReportRate => bool: false если read-back не совпал/
  устройство переподключилось после смены частоты). В шапке вместо батареи — ⚡частота.
- Панель #system (src/ui/system.ts): частота + Применить, win-lock, WASD, RT-stab 0..125,
  сон 24Г/BT 1..60 мин + deep 10..60. state.kbOpt/sleep/rate; reads в connect с catch→undefined.
- 6 тестов (tests/system.test.ts, stateful SysMock). 53/53, tsc/lint/build 0.

## Следующие шаги
- [x] Этап 0 ядро: транспорт+идентификация подтверждены, команда tables 133 (research/PROTOCOL.md)
- [x] Read-only дампы GET_* (infor/magnetism/debounce/...) → векторы в research/captures
- [x] Реверс per-key RT чтение+запись (0xE5/0x65): единица 0.005 (fw1298), round-trip live, откат сверен
- [x] Этап 1: TS-библиотека (pnpm+vite+vitest, mock+эмулятор) — 15/15, lint=0, build=0
- [x] Этап 1.2: магнитный WRITE-движок (setMagnetismChunk/Slots) — готов для UI-редактора
- [x] Этап 2.1: WebHID-подключение в браузере + device info — проверено Chromium 159/Mac
- [x] Этап 2.2a/b: карта слотов + редактор RT (diff+read-back) — код и тесты готовы
- [x] Этап 2.2c: прогон редактора в браузере на железе (Mac, tunnel) — \` live-применение,
      read-back 400/400/20/20
- [x] Этап 2.3: SOCD/snap-пары (simple per-slot write, KEYMODE=1Б, SNAP=партнёр) — код+тесты
- [x] Этап 2.4-2.6: подсветка + per-key RGB + СЕМЕЙНЫЙ FIX (J8→i→t: MAXSPEED=4
      (2026-12-28: 3 принадлежит u0/k0026, не J8),
      DAZZLE=7/NORMAL=8, LightList 26, LIGHT_LAYOUT(ge), picture [8c/0c,layer,255,page])
- [x] Этап 2.7: система (KBOPTION/sleep/report; GET_BATTERY был ошибкой→GET_REPORT)
- [x] Живые прогоны 2.3/2.4/2.7 нативно (hidraw, live-write-check.py 7/7); в Chromium осталось: HID-анимация, per-key RGB
- [ ] Keymap/layers (0x89 эхо — тупик), macros 0x0B/0x8B, knob — в roadmap.md
- [x] Коммиты 2.2..2.7 — baseline 2d589b1 (один коммит, 53 теста)
- [x] Демо-режим ?demo=1 на MagnetismMockTransport (инфо/LED/KBOPTION/sleep/report)
      — замеры без железа; 56/56 тестов. Незакоммичено: demo + playwright в devDeps
- [x] UI-ревью «до»: промер на 375/768/1440: axe label critical, hscroll
      573/1455, шрифт 7–8px, цели <24px, нет reduced-motion; контраст 37/37 OK
- [x] UI-доводка Wooting Hub (этап 4), раунд А (фонд, выбран 2026-12-23):
      после правки: axe 1 critical → 0, hscroll 573/1455 → 0,
      tiny_font 108 → 0, small_target 15 → 0, reduced-motion/contrast добавлены;
      контраст 33/33 (было 37 — скрытые строки не рендерятся). Баги: [hidden]
      перебивался display:grid; SVG-значения 7→12px, скрыты <700px. Коммит 40f95d0.
- [x] UI-доводка раунд Б (вкладки): tablist Ход/SOCD/Подсветка/Система, одна
      панель видна, стрелки/Home/End; клавиатура sticky на десктопе; регрессий нет (axe 0, hscroll 0, контраст 18/18 — одна панель). Незакоммичено.
- [x] UI-доводка раунд В (визуал): heat-легенда SVG (0.10→3.40 мм), RT-точки
      на клавишах с кастомным RT (isCustomRt), токены --cap/--kb-text/--kb-val;
      регрессий нет (axe 0, hscroll 0, контраст 18/18), 57/57 тестов. 87aae1c.
- [x] Косметика: русские подписи sleep (Сон · провод/BT, Глубокий сон), h1 в одну
      строку, подпись «RT изменён» у легенды; проверки чистые (axe 0, hscroll 0). 83aa89f.
- [x] Макросы (0x0B/0x8B): кодек macro.ts (buffToMacroEvents/macroEventToByte,
      пары action+delay, mouse_move 249), клиент getMacro/setMacro/clearMacro,
      mock постранично, вкладка «Макросы» (слоты 0–49 лениво, шаг-эдитор);
      64/64 тестов, проверки чистые. НЕ проверено живьём: число слотов и clear
- [x] Keymap/layers (0x09/0x89): GET `[89,0,255,page,layer]` ×8 = 512 Б (раньше
      эхо из-за отсутствующего 255), SET per-slot quad + read-back; кодек
      квадов (key/forbidden/macro/unknown), factory-матрица из J8,
      вкладка «Раскладка» (слои 0–3, клик по клавише); 70/70, проверки чистые.
      Живая проверка чтения/записи — TODO
- [x] Этап 3 — прошивка (USB main MCU): boot 0x7F+магия, [BA C0] старт,
      сырые 64Б чанки, [BA C2] проверка (byteSum); вкладка «Прошивка»
      (файл .bin, чекбокс + confirm, прогресс); 77/77, проверки чистые.
      НЕ проверено живьём: boot VID/PID, интерфейс в boot-режиме
- [x] Этап 4 — доставка: README, CI (ручной sha256-checkout, tsc 5.9 в
      devDeps), wrangler.toml; CI зелёный, run 51117381570. Вручную
      остался только проект Cloudflare Pages
- [x] Knob: consumer-квады [3,0,usage,0], секция «Крутилка» в «Раскладке»
      (слоты 90/91/92); 77/77, проверки чистые, CI 51133187069 зелёный
- [x] Система перегруппирована в секции (49ed4f1), живая анимация
      нажатий из HID 0x07 inputreport (декодер + тест, фильтрация по
      reportId коллекций 0x07); доставка репортов браузером — проверить
      на Mac при живом подключении. CI 51169520807 зелёный
- [x] Полировка по замечаниям (41dd074): 3D-клавиши двумя частями +
      анимация нажатия по указателю (press() API готов к input-репортам),
      диаграмма свитча-сечение, раскладка: источник кликом (без списка
      из 80), макросы в 2 колонки, focus-visible акцент, max-width 1600;
      3.4 мм — подтверждено бандлом (travelSetting max 3.4), CI 51165085125 зелёный
- [x] Дизайн «Приборная панель» (BRIEF.md) — заменён референс-редизайном
      MONSGEEK-класса: оболочка nav/инспектор/дек (03ed3cc), 3D-клавиатура
      (8f34302), редактор-деск (472df87); CI зелёные,       клавиатура-испытуемый, модули 01–07, состояния; проверки чистые,
      CI 51139451810 зелёный


## Этап 2.8: живые write round-trip + СЕМЕЙСТВО t (2026-12-23, важно!)
- ОШИБКА ФАМИЛИИ: J8 → i (ca6eb213) → t (295b1b1f), константы FEA_CMD_*
  НЕ переопределены ни в i, ни в J8 — раньше в commands.ts смешаны cf34-
  значения (KBOPTION 6/134, sleep 18/146, keymatrix 9/137, profile 5/133,
  debounce 145). Правильные (t, проверены живьём): KBOPTION 9/137,
  sleep 17/145, keymatrix 10/138, profile 4/132, debounce 6/134,
  report 3/131 (был верен). GET_KEYMATRIX 0x8a отдаёт СЫРЫЙ пейдж без
  эха (первый байт = данные, часто 0) → acceptZero обязателен.
- SIMPLE-запись 0x65: заголовок 8 байт, значение с офсета **8** (было 5 —
  устройство читало нули и затирало слот). Байт 3 = индекс слота.
- SNAP (param 9): 1 байт/слот, 2 GET-страницы, 0xFF = unpaired; пишется
  только первый байт payload (simple и chunk). getSnapMap → Uint8Array.
  KEYMODE (7): тоже 1 байт/слот; chunk-запись — 56 байт = 56 слотов.
- Пустой слот макроса = страницы 0xFF (не нули): getMacro останавливается
  и на 0xFF. Фабричные макросы в слотах 0/1 (repeat 5, A/B/C/Enter).
  clearMacro (ноль-чанк) работает.
- scripts/live-write-check.py: нативный hidraw round-trip (snapshot →
  write → read-back → restore → verify; hidraw требует двойного чтения —
  первый ответ может быть предыдущим отчётом). 7/7 PASS живьём: kb,
  sleep, light, keymap (Q→A), macro, snap, report 8000→4000. Устройство
  после прогона сверено с исходным состоянием. 81/81 тестов.
- Ещё не проверено живьём: per-key RGB (user picture), HID-анимация
  нажатий (нужен браузер), прошивка.
- Per-key RGB (user picture 0x0c/0x8c): живой round-trip 2026-12-23 PASS
  (live-write-check --only lightpic): запись 7 кадров [0c,layer,255,page,
  size,sizeHi] +56B@8, read-back 6×64B; байты 378..383 не пишутся и
  сохраняются. TS setLightPicBytes verify на все 384 байта поэтому валиден.

## Прошивка: boot-режим исследован (2026-12-23, не прошивалось)
- Boot-flow в Akko Cloud (index.291e3a00.js, класс kd): boot_usb шлёт
  [0x7F, 55 AA 55 AA, 0, 0, BIT7], ждёт re-enumeration; findBootDevice
  матчит список `nd` (bootKeyboard): vendor 0x3151, usagePage 0xFF01,
  usage 1, PID 0x4001/400D/4016/4019/401A/4036/403B/5001/5024/502A/
  5047/5049/504D/5057 (+16410 на 0xFFFF). t.upgrade: header offset 20480.
- Наш firmware.ts уже совпадает: boot frame, [BA C0] start, [BA C2]
  verify с Checksum.None, r[4]===85. Добавлено: BOOT_FILTERS +
  requestBoot() (boot-устройство не среди выданных), pickVendorCollection
  fallback на 0xFF01/1; UI-флоу теперь просит выбрать boot-устройство.
- Осталось живьём: вход в boot + перечисление (без файла прошивки —
  безопасно, выход — перетык кабеля), затем flash только с бэкапом.


## Этап 2.11: профили, RF-версия, заводской сброс (2026-12-24, железо не трогали)
- `setCurrentProfile(t)` в t (295b1b1f): `[FEA_CMD_SET_PROFILE=4, t]` + vendorSleep, ответа нет.
  `getCurrentProfile()` = `e[1]` **без масштабирования**. ×4 и //4, которые встречаются в
  45970be6 (другое семейство), здесь применять нельзя — иначе UI врёт на слой.
- `AkkoClient.PROFILES = 4` (карточка 3800: `layer: 4`), вне 0..3 отказ до отправки кадра.
- RF-домен: в нашей цепочке `FEA_CMD_GET_RF_VERSION` переопределён в **07fba9e5.js** на 197
  (0xC5); в базовом t он 128 (0x80) - если брать константу оттуда, читаешь не то. Значение
  `e[2]<<8|e[1]`; 0 = домена нет. Наш `getRFVersion()` ловит и «не ответили» (несовместимая
  прошивка отвечает нулевым репортом, `command()` поднял бы ошибку) → `undefined` → UI
  «нет данных» вместо выдуманной версии. Там же в 07fba9e5: Nordic boot 67/68, GET 195/196,
  `BOOT_INFOS` = 0x3151:5030 и 0x3151:503A, `getDeviceIsBoot` = 0x8F → byte[9]===1.
- `reset(t=true)`: `[SET_RESERT=1]` + vendorSleep(2000); в UI это `resetFactory()` с 2 с
  ожидания и последующим полным перечитыванием - проверять нечем, борт не отвечает.
- Чип `#rf` в шапке скрыт, когда версии нет (пустой чип с «—» выглядел бы как данные).

## Этап 2.12: калибровка хода (2026-12-24, реверс + UI, железо не трогали)
- Последовательность официальна (`setJiaoZhunKaiGuan` в t): `_setZuiXiaoXingChengJiaoZhun(true)`
  → `N(2000)` → `(false)` → `_setZuiDaXingChengJiaoZhun(true)`; выключение = `max(false)`.
  Пока `max` включён, борт пишет измеренный ход в param **254**; `getJiaoZhunXinXiLoop`
  крутится только при `!isDeviceInWirelessMode` - по беспроводу ход не измеряется.
- Чтение: `_getMulitMagnetismCMD(254, 4)` = `[0xE5, 254, 1, page]` × 4 страницы по 64 Б →
  u16le × 128. Это ровно наш `getMagnetismArray(254, 4)`, отдельного кодека не понадобилось.
- Порог «клавиша измерена» - из UI-чанка 6a0d293b.js: `r = version < 768 ? 1 : 300`,
 Fill по высоте = `min(значение, r)/r`, т.е. 300 raw = 1.50 мм на шаге 0.005. Наш
  `calibrationDoneRaw(fwVersion)` повторяет это правило (не TRAVEL_MAX_MM!).
- Официальный экран перехватывает `keydown` и глотает нажатия (`preventDefault`), потому что
  иначе клавиатура печатает в то, что под фокусом. У нас репорты идут мимо DOM, так что
  перехват не нужен - но нажатия всё равно уходят в систему, и это сказано в подсказке.
- `_getJiaoZhunXinXi` дедуплицирует слоты по `original`/`index` (в чужих матрицах один HID
  встречается дважды); у нашей 5075 слот = позиция, так что дедуп не нужен.
- `KeyboardView.setCalibration(state | null)`: на кейкапе растёт `rect.calib` снизу вверх
  (0 → capH), цвет кейкапа красный #4a2323 / янтарный #8a5a2a / зелёный #2c7f57, opacity
  0.55 пока не дожато и 0.85 когда измерено. На время калибровки с деки убираются тепловая
  шкала, RT-точки и LED-точки - они про настройки, а не про измерение.
- **Владение декой** (правило из правок): раскраска измерения принадлежит вкладке
  «Калибровка». `activateTab` при уходе делает `view.setCalibration(null)`, при входе -
  `calibPanel.repaint()`; `paint`-хук в main.ts красит дека только когда активна эта вкладка,
  иначе поллинг прохода перекрашивал бы чужую вкладку через 350 мс.
- Разоружение стоит на всех выходах: кнопка «Завершить», ошибка чтения, пропажа борта
  (`tick` видит `!ready()` и гасит поллинг), `pagehide` → `releaseTravelCalibration()`
  (sendFeatureFinal, без ожидания). Калибровка - не запоминаемый режим (в отличие от
  живого хода, `akko.live-travel`): каждый заход начинается с «выключено».
- Магнитная мокапа: `simulateCalibrationPresses(step)` (только демо) - пока `0x1e` взведён,
  каждое *чтение* (страница 0 из четырёх) измеряет ещё `step` слотов; `0x1e=1` сначала
  обнуляет param 254, как борт на новом проходе. Слоты 42 и 78 остаются на 140, чтобы
  состояние «нажато, но не дожато» было достижимо без железа.
- `0x01` в мокапе = `restoreFactory()`: чистит магнитные параметры, картинку, KBOPTION,
  сон, частоту, макросы, матрицы слоёв и профиль.

## Живой ход: переключатель переехал и заговорил (2026-12-24)
- `input[data-live]` убран из подписи разреза (`.live-src` больше нет) и живёт в
  блоке `.livemode` над `#editor .sliders-grid` - там, где человек настраивает ход.
  Селектор `#editor [data-live]` не изменился; в `#inspector` свой `[data-live]`
  (чип «Сработала»), не путать.
- Рядом с ним состояние одним словом (`[data-live-state]`, `data-mode` =
  device/off/on/busy) и описание через `aria-describedby`. Слово пишет
  `setLiveState(...)` - вызывается из `setOffline`, `setOnline`, обработчика
  `change` (до полёта, после успеха, после отказа) и `setLiveTravelUi`, чтобы
  отказ борта не оставлял на экране «Идёт ход».
- `setOnline` считает состояние и по хуку тоже: без `h.setLiveTravel` (демо-режим,
  панель без транспорта) переключатель недоступен и честно говорит
  «Нужна клавиатура», а не притворяется рабочим.
- В демо включить канал нельзя намеренно: `setLiveTravel: DEMO ? undefined : ...`
  в `main.ts`, поэтому проверять «Идёт ход» вживую можно только на реальном борту.

## Нажатия не подсвечивались: мост терял зеркала нажатий (2026-12-24)
- Симптом: на «Ходе клавиш» физическое нажатие не даёт ни подсветки кейкапа, ни хода
  в разрезе. Причина не в кабеле: `/proc/<pid>/fd` моста показывал
  `/dev/hidraw0 (deleted)` и `/dev/hidraw1 (deleted)`, а `/ping` -
  `"inputError": "/dev/hidraw1: OSError [errno 5]"` при `"listening": true`.
 hidraw0/hidraw1 - это boot-репорт (id 0) и bitmap+аналог (id 1 и 5); мост после
  перетыкания держал удалённые ноды и получал EIO на каждом чтении.
- Старый код снимал дескриптор только при `ENODEV`; при `EIO` мёртвая нода остаётся
  «читаемой» навсегда, поэтому цикл крутил CPU и молчал. В `scripts/hid-bridge.py`:
  `FATAL_READ_ERRNOS` (EIO/ENODEV/ENXIO/EBADF/EPIPE) закрывает ноду, а `_rescan()`
  заново находит интерфейсы сначала по соседству с `--dev`, потом по VID:PID
  (`input_nodes_for`), с backoff 1..10 c. Нить запускается даже с нулём открытых нод,
  так что клавиатура, воткнутая позже, подхватывается без рестарта моста.
- `describe()` теперь отдаёт мёртвую ноду как `listening: false` + `error` вместо
  вечно «true» - страница обязана иметь возможность сказать «нажатия не зеркалятся».
- В UI (`src/protocol/remote.ts` типы + `src/protocol/remote.ts`/`main.ts`) состояние
  зеркала покажется в сайдбаре; сам мост лечится только рестартом процесса со свежим
  кодом - на момент разбора клавиатура была вообще не видна машине (нет /dev/hidraw*,
  ничего в lsusb), то есть обрыв был физический в 15:53 (в логе 503
  «/dev/hidraw2 недоступен»).

## Профили перестали прятаться (2026-12-24)
- Панель «Раскладка» раньше читала номер профиля (0x04/0x84) из селектора слоёв и
  подписывала его «Активный слой»: профиль и слой - разные вещи (кадр матрицы несёт
  и профиль, и слой; читается всегда профиль 0). Теперь отдельный блок `.profilerow`
  с `[data-profile]`, chip «Активный профиль: N» и кнопкой «Переключить на профиль N».
- Честное предупреждение через `[data-profilehint]`: активен не нулевой профиль -
  `warn`, потому что назначения ниже уходят в матрицу профиля 0 и на активную
  раскладку не влияют. Доступ к матрице других профилей не проверен на живом борту.
- Выбор в `[data-profile]` переживает перерисовки (`profileTouched`), иначе любое
  чтение сбрасывало pending-переключение обратно на активный профиль.

## Курсива в интерфейсе нет (2026-12-24)
- `<i>` используется как контейнер (состояние разреза «Сработала», полоса калибровки,
  колонки диффа), браузер рисовал его курсивом. В reset-блоке `i, em { font-style: normal; }`.

## Айдентика и типографика (2026-12-24)
- Шкала собрана в токены в `:root` (`--t-display` 22 / `--t-page` 18 / `--t-section` 16 /
  `--t-body` 14 / `--t-dense` 13 / `--t-meta` 12 / `--t-label` 11px), шаг ~1.15. Размер теперь
  выбирается ролью, а не вкладкой: заголовок панели, подзаголовок, проза, надзаголовок, контрол
  и читаемое значение имеют по одной сигнатуре на всех семи вкладках.
- Две семьи по ролям: sans - читается, mono - измеряется. Sans - Golos Text (cyrillic+latin,
  400/500/600, fallback 'Segoe UI'/system-ui): пришёл 2026-12-24 на смену IBM Plex Sans Condensed,
  который экономил ширину ценой читаемости; ширина Golos dense-сетку держит - аудит на 1440/390
  (`type-shots.mjs`) прошёл без обрезанного текста, наложений SVG-подписей и hscroll. Проверка,
  что families реально применились: `font-check.mjs` (document.fonts.check по кириллице +
  computed font-family по ролям). У моно четыре размера и каждый что-то
  значит: 11 подпись, 12 фоновые данные, 14 значение в работе, 16 одно живое значение в фокусе.
- Три веса (400/500/600), `b`/`strong` = 600, отрицательный трекинг запрещён, `tabular-nums`
  на `:root` (цифры не скачут под живым ходом). Вне шкалы только `--t-diagram` 10px - подписи
  разреза свитча.
- Частные ловушки, которые уже вылезли: `.hint` был и прозой (14 sans), и моно-читалкой в
  `#macro .steps-head` - значение длительности переехало на класс `.dur`; сообщение в рамке
  `[data-msg]` было 13px внутри блока, который в пустом виде наследует 14px прозы, - теперь
  сообщение живёт на прозовом уровне и не меняет размер при появлении текста.
- Аудит не повторять руками: `/tmp/akko-tools/type-audit.mjs` (по одной сигнатуре на роль по
  всем вкладкам + размеры на странице), `type-stray.mjs` (видимый текст вне шкалы),
  `type-shots.mjs` (1440/390 по вкладкам, режет текст, наложения SVG-подписей, hscroll).

## Нажатия не приходили при прямом WebHID (2026-12-24)
Симптом с ноутбука: борт читается целиком (модель, v1298, rf v2311, 8k), «Живой ход»
взводится, а нажатие клавиши не даёт ни подсветки кейкапа, ни хода в разрезе.
Причины оказались две, и обе настоящие:
1. **Слушался только feature-интерфейс.** Chromium режет одну клавиатуру на несколько
   `HIDDevice` (по top-level коллекциям), и chooser отдаёт их разом, а `WebHidTransport`
   подписывался на `inputreport` ровно того устройства, где нашлась 0xFFFF feature-коллекция.
   Прессы (id 0 boot, id 1 bitmap) и аналог (id 5) приходят с других интерфейсов.
   Теперь `attachPeers()` открывает все выданные интерфейсы той же платы, у которых есть
   входной канал, а `liveInterfaces()` - то, на что реально вешается слушатель.
2. **`inputChannels()` не знал настоящих клавиатурных коллекций.** Он принимал за прессы
   только usagePage 0x07, а top-level клавиатура - это usagePage **0x01** с usage **0x06**
   (boot-клавиатура - usage **0x01**). Страница 0x07 принадлежит полям самого репорта,
   их мост видел внутри дескриптора - поэтому через мост всё работало, а напрямую карта
   каналов выходила пустой и репорты молча выбрасывались. 0x07 оставлен defensively;
   consumer (0x0c) и мышь (0x01/0x02) не принимаются намеренно - иначе из них
   разлагаются нажатия, которых не было.
Неизвестные id с интерфейса без описанных коллекций читаются через `FALLBACK_CHANNELS`
(0/1 - kbd, 5 - vendor), остальное не претендует на разбор.
Сайт говорит правду: в `#hid-msg` пишется «живой ход идёт с N интерфейсов» либо
предупреждение, что командный канал есть, а интерфейса нажатий нет.
Проверка без железа: `tests/transport.test.ts` (таблица коллекций из настоящих
дескрипторов: id 1 - kbd, id 5 - vendor, consumer/мышь - пусто) и
`/tmp/akko-tools/webhid-ifaces.mjs` + `webhid-analog.mjs` на подставной плате из двух интерфейсов (`navigator.hid` c feature + input + consumer): connect, press id 1 с peer-устройства
даёт `g.held` на A и «Сработала», id 5 роняет шток, consumer не подсвечивает ничего,
consumer-интерфейс вообще не открывается.

## Ход клавиши прыгал: удержанная клавиша парковалась в ноль (2026-12-24)
Симптом с ноутбука: нажимаешь и держишь - разрез мигает Сработала/Отпущена,
клавиша как будто прыгает. Оказалось, что после multi-interface-подписки в канал
штока пришли четыре независимых источника правды, и три из них враньё:
1. **Парковка по тишине под удерживаемой клавишей** - главный. Пока клавиша
   удерживается без движения, борт перестаёт слать кадры хода (поток - про
   движение), и таймер «400 мс тишины = отпустили» опускал шток в ноль под
   пальцем. Любой следующий джиттер поднимал обратно: пресс/релиз с частотой
   джиттера. Теперь парковка смотрит на цифровой канал: `EditorHooks.deviceHeld`
   (main спрашивает `live.held()` по слоту, который показываем), и пока борт
   считает клавишу нажатой, шток держится на последнем замере. Отпустил -
   цифровой канал релизит, тишина паркует как раньше.
2. **Чужие кадры красили не свою клавишу.** Кадр 0x05 называет свой слот, а
   разрез анимирует показываемую клавишу. Нулевой кадр про другую клавишу
   (холостый бит борта) уводил шток в ноль и подсвечивал чужой кейкап. Правило в
   `src/ui/live.ts` (`applyTravel`): кадр без слота или про показываемую клавишу -
   красим; кадр про другую клавишу без движения - молча игнорируем; с движением -
   переходим на неё и красим туда.
3. **Прессы с двух интерфейсов стирали друг друга.** `pressedBySource` был
   ключёван по id репорта, а interfaces теперь два и больше: пустой bitmap-репорт
   со второго интерфейса снимал клавишу, которую первый всё ещё держал. Претензии
   теперь ключёваны по (источник, id) - `live.apply(..., source)`, транспорт
   передаёт метку интерфейса, мост - 'bridge'. Клавиша нажата, пока её держит
   хоть один интерфейс; релиз снимает только свою претензию.
4. **Слепые интерфейсы - только в крайнем случае.** `attachPeers()` сначала берёт
   интерфейсы с описанными коллекциями, и лишь если таких нет вовсе - те, про
   которые Chromium ничего не сказал. У этой платы есть интерфейсы, где id 0/1/5
   означают совсем другое, и разбор их как bitmap нажатий добавлял фантомов.
   Analog-канал заодно имеет один источник: `travelSource` (первый интерфейс,
   который его несёт), второй поток id 5 воевал бы со штоком кадр за кадром.
Проверка headless на подставной плате с **двумя** клавиатурными интерфейсами
(`/tmp/akko-tools/flicker-e2e.mjs`, трасса мутаций по разрезу и деке): ноль
пропусков подсветки, ноль перепрыгиваний кейкапа, ноль «отпусков» в середине
удержания; глубина при этом читается правильно (0.20 -> 0.60 мм, шаг 0.005), а
после релиза шток возвращается в 0.00 и подсветка гаснет. Юнит-тесты: 3 новых в
`tests/live.test.ts` (спор interfaces, «кто держит - тот и снимает», холостой кадр
не выбирает клавишу), 2 в `tests/editor-ui.test.ts` (тишина под удерживаемой
клавишей vs тишина после релиза), 2 в `tests/transport.test.ts` (приоритет
описанного интерфейса, слепой только когда больше нечего). 286 зелёных.
Железом не воспроизводилось: если у тебя мигание осталось, нужен лог кадров
(`#diag` на странице) - по нему видно, шлёт ли борт нулевой ход по удерживаемому
слоту или нет.

## Нажатия клавиш не управляют страницей (2026-12-24)
Настройка хода - это одно и то же нажатие много раз подряд, и браузер в этом
занятии участник вредный: стрелка увозит дашборд из вида, Space листает, а F5
перезагружает вкладку посреди чтения. Отдельная ловушка - слайдер, оставшийся в
фокусе после клика: стрелка с физической клавиатуры тихо меняет значение актуации.
Переключатель «Клавиши не управляют страницей» живёт в панели «Ход клавиш» под
«Живым ходом» (тот же визуальный язык, то же состояние словами), хранится в
`akko.keyguard`, по умолчанию включён и держит клавиши **только пока подключена
настоящая клавиатура** - демо-мок ничего не нажимает, поэтому в демо и без борта
страница слушается как обычно.
Держим: стрелки, Space, PgUp/PgDn, Home/End, F1-F12. Не держим: буквы, Enter
(им подтверждают), Tab (им ходят по фокусу), Escape, и любое сочетание с
Ctrl/Cmd/Alt - там человек целится в браузер. В текстовых полях (input текстовых
типов, textarea, contenteditable) клавиши остаются набором текста; input[type=range],
select и color-well - не текст, там стрелка меняет значение, поэтому держим.
Реализация - `src/ui/keyguard.ts`, слушатель на `window` в **capture**-фазе:
preventDefault снимает только ответ браузера, собственные обработчики панели
(нажатие на кейкап, симуляция хода по Enter/Space) продолжают видеть событие.
Чип на переключателе на 2.2 с называет удержанную клавишу («Держим F5») - иначе
переключатель выглядит обещанием, которое нельзя проверить.
Железом не проверялось (браузер подставной): headless на плате из двух interfaces -
scrollY не двигается от стрелок/Space/PageDown/End, F5 не перезагружает вкладку
(`window.__alive` жив), в поле ввода печатается и каретка ходит, после отпускания
страница снова листается (scrollY 967), выбор переживает перезагрузку, в демо листается
сразу; юнит-тесты `tests/keyguard-ui.test.ts` (11) - ровно те же границы на jsdom.

## Картинка клавиш читалась эхом собственного запроса (2026-12-24, важно!)
Симптом с живой клавиатуры: «Залить» в блоке «Цвета клавиш» -> `lightpic verify failed at
byte 0: 140 != 0`. 140 = 0x8c = CMD.GET_USERPIC, то есть в байте 0 лежал НАШ ЗАПРОС.
Причина: борт отвечает в тот же 64-байтовый feature-буфер, в который была записана
просьба, и чтение, пришедшее раньше, чем устройство успело его заменить, отдаёт эту
просьбу обратно. hidraw маскирует это двойным `recv()` («discard: first read can be the
previous report» в `scripts/live-write-check.py`), WebHID такого шага не имеет вовсе -
`sendFeatureReport` + `getFeatureReport` дают ровно то, что лежит в буфере. Мок
(`MagnetismMockTransport`) отвечал payload'ом сразу, поэтому 286 тестов были зелёные, а
браузер падал. Запись (7 кадров `[0c,layer,255,page,size,hi]` + 56B@8) была корректна с
самого начала - врал только read-back.
Что сделано:
- `AkkoClient.command(..., { echoGuard: true })` - если ответ совпадает с запросом
  первыми 8 байтами (заголовок + контрольная сумма BIT7), запрос отправляется заново и
  читается ещё раз; так же перечитывается и весь стор перед тем, как объявить ошибку
  (флеш живёт медленнее кода). Проверка узкая намеренно: для 0x87/0x8apayload'ы могли бы
  случайно совпасть с запросом, а здесь это стоит четырёх конкретных байт.
- Включена только для `GET_USERPIC` (0x8c) - там эффект доказан железом.
- Ошибка больше не говорит «byte 21»: `LightPicMismatch` несёт `slot`, а UI превращает
  его в `клавиша «Esc»: борт вернул 0, ждали 255` (`keyLabel` переехал в `ui/model.ts`).
- Проверка верификации ограничена 378 байтами (126 клавиш) - хвост 128*3 провод не
  пишет никогда, сверять его значит выдумывать расхождение.
- Мок научился играть неряшливый борт: `echoReads = N` - следующие N GET-команд отвечают
  сами себе. Без этого guard был бы покрыт только железом.
Проверено: юнит (картинка с ненулевым байтом 0, две «эхо»-страницы, имена клавиш в
ошибке, хвост 378..383) + headless-Chromium на подставной плате, где каждая из шести
страниц верификации один раз отдала собственный запрос: `Залито ✓ 81 клавиш · #00d4ff`,
81 кейкап перекрашен, 0 ошибок страницы.

## Подсветка: одна палитра и две отдельные кнопки (2026-12-24)
Претензия: «зачем кнопка Применить, если яркость и так работает» + «две одинаковые
палитры, переработать блок». Разобрано по существу: это ДВЕ разные записи, и UI их
смешивал. Теперь:
- `.palette` - одна общая полоса цвета (input + свотчи + чёрный «выключить клавишу»),
  потому что один и тот же цвет уходит и в эффект, и в заливку; точка-свотч внутри обеих
  кнопок повторяет текущий цвет, чтобы связь была видна без объяснений.
- `.lcard[data-card=effect]` - «Эффект на всём борту» (0x07) с меткой «Есть незаписанные
  изменения»: слайдеры до нажатия кнопки живут только в интерфейсе, и теперь это сказано
  состоянием, а не догадками.
- `.lcard[data-card=keys]` - «Цвет отдельных клавиш» (0x0c) со счётчиком и словом по
  скоупу («1 клавишу» / «14 клавиш в ряду» / «81 клавиш»).
- «Своя картинка» - единственный режим, который эти цвета показывает; панель говорит об
  этом и даёт кнопку «Включить «Своя картинка»» вместо того, чтобы оставить пользователя
  смотреть на непрокрашенную деку.
- Заливка сама просит страницу переключить деку в режим «Картинка» (`showPicture` хук +
  `setDeckPicture` в main.ts): иначе человек красит клавиши, которых не видит.
- `setOff` больше не глушит палитру: при выключенной подсветке заливать всё ещё можно,
  это запись в память борта, а не в свет.
Сообщение одно (`[data-msg]`, `aria-live=polite`) - второго поля для ошибок не нужно.

## Y подсвечивался как Z: вендорские легенды перепутаны (2026-12-25, важно!)
Симптом с живой клавиатуры: «нажимаю Y - прожимается Z, и наоборот; сама
клавиатура печатает правильно». Причина не в железе и не в режиме Win/Mac:
раскладка в вендорском бандле (`research/akko-cloud-v4/app/dist/js/
index.291e3a00.js`) содержит ДВЕ таблицы для последних букв -
`code:"KeyY",value:28` и `code:"KeyY",value:29` рядом. Генератор
`scripts/extract-keymap.py` шёл по таблицам подряд и отдавал победу последней,
поэтому `keymap.json` выдал KeyZ=28, KeyY=29. HID Keyboard/Keypad для букв
непрерывен (a=0x04..z=0x1D, то есть y=28, z=29), и это же подтверждает драйвер
`research/webdrivers/ry/main.pretty.js` (`keyName:'Y', value:28`).
Что сделано:
- генератор применяет `CANON` (буквы 4..29, цифры 30..39) ПОСЛЕ вендорских
  таблиц и печатает `crossed vendor legend at usage N`, когда легенда
  расходится с страницей USB; перегенерация идемпотентна;
- `src/device/keymap.json`: изменились ровно два слота - 16 стал Z (usage 29,
  геометрия Z x=100 y=203), 38 стал Y (usage 28, геометрия Y x=303 y=111);
  `default-matrix.json` (дамп `defaultMatrix`) не тронут - он всегда был верен;
- тесты в `tests/model.test.ts`: непрерывность букв/цифр по всей карте и явный
  контроль Y (usage 28, y=111) / Z (usage 29, y=203).
Проверено headless на подставной плате: usage 28 -> `Y (slot 38)`, 29 -> `Z`,
A/Q/W/X/V/B на месте; кейкап Y подсвечивается в ряду QWERTY между T и U.

## Без кабеля: радио видно, Bluetooth честен (2026-12-25)
«По Bluetooth и через радиоканал не подключается». У вендора USB-приёмник -
ОТДЕЛЬНЫЙ класс устройств (`dongle`) с тем же служебным интерфейсом
usagePage 0xFFFF / usage 2 (обычно interface 2) и своим product id на партию,
поэтому список из двух точных пар их не ловил. Что сделано:
- `AKKO_FILTERS` получил пару `0x38ee:0000` и фильтры по вендору
  (`{vendorId: 0x38ee}`, `{vendorId: 0x3151}`): приёмник появляется в окне
  выбора, при этом чужие клавиатуры - нет;
- транспорт ставится на тот из выбранных интерфейсов, у которого есть
  вендор-коллекция (`devs.find(d => pickVendorCollection(d)) ?? devs[0]`):
  приёмник всегда приносит рядом и обычную HID-клавиатуру;
- Bluetooth: стек отдаёт только стандартную HID-клавиатуру, канала 0xFFFF в
  ней нет. Вместо `no 0xFFFF feature collection on 38ee:2` -
  `NoVendorCollectionError`: в строке состояния коротко (`Устройство
  38ee:0002 не отдаёт служебный интерфейс 0xFFFF`), в диагностике - что это
  значит и что делать (провод либо приёмник 2.4 ГГц).
Тесты: `tests/transport.test.ts`, describe «a board without a cable» (фильтры,
выбор интерфейса, текст ошибки). Железом не проверялось - клавиатура у
пользователя на ноутбуке.

## 3.40 это потолок записи, а не высота хода (2026-12-25)
«RT 0.005 мм и общий ход 3.60 мм - проверь». Константы совпадают с карточкой
модели 3800: `travelSetting.travel` = 0.1–3.4 шаг 0.005,
`firePress`/`fireLift` = 0.005–2.5; шаг слайдера 0.005 - это ровно одна
единица raw при множителе 200. 3.60 мм нигде в базе вендора как настройка не
существует: это ИЗМЕРЕННЫЙ ход (аналоговый канал репорта 0x05, клавиша в самый низ
- ~3.6), и панель вела себя нечестно - инспектор печатал 3.60, слайдер резал до
3.40, а следующая запись молча переписывала чужие 3.60 на 3.40.
Что сделано:
- `MEASURE_MAX_MM = 4` (физический предел хода) - для всего, что показывает
  измерение; запись порога по-прежнему живёт в карточном диапазоне;
- `widenRange()`/`extendRuler()`: диапазон слайдера и линейка раскрываются под
  то, что реально хранит борт (только для актуации/отпускания; rapid trigger -
  конфиг, а не измерение, и значения выше карточки остаются за пределами
  слайдера), подпись конца линейки и `input.max` едут за ним;
- строка слайдера больше не мирит два разных числа: если значение пришлось
  обрезать, в ней печатается `2.50 мм · raw 720 · вне диапазона`;
- глубина симулированного нажатия считается от точки активации, а потолок -
  от физического хода: раньше клавиша с активацией 3.60 опускалась до 3.40 и
  при этом читалась как «Отпущена».
Тесты: `tests/editor-ui.test.ts` (раскрытие диапазона, потолок у RT, строка слайдера,
пересечение порога, запись 720 вместо 680).
Попутно: шаг 0.005 мм не влезал в формат - `0.005.toFixed(2)` давало `0.01 мм` и в
подписи минимума RT, и в значениях вроде 1.235. `fmtMmLabel` печатает три знака,
когда третий ненулевой; подпись диапазона (`range-ends`) переехала на обе колонки
слайдера, чтобы длинное значение справа не резало её на два ряда. Headless: `act/rel max=3.6`,
`axis-end 3.60 мм`, нажатие Y даёт «Сработала», ничего не вылезает за SVG.

## Разрешение браузера - это не рабочий интерфейс (2026-12-25, важно!)
Симптом с живой клавиатуры: «device did not answer 0x8f» при подключённом проводе,
в диагностике TX запроса и шесть RX нулей. Виноват наш же предыдущий шаг: фильтры
расширили под приёмник 2.4 ГГц - и транспорт стал садиться на первый попавшийся
интерфейс с коллекцией 0xFFFF. У борта таких интерфейсов несколько, и отвечает
только один: остальные принимают запрос в свой feature-буфер и молчат. Дескриптор
об этом не сообщает, поэтому угадывание по usage/report-size в принципе не работало.
Что сделано:
- `src/protocol/bind.ts` - `bindBoard()` шлёт каждому кандидату по одной
  `GET_INFOR` (3 попытки) и оставляет тот, что ответил; молчащие закрываются
  (`close()`), чтобы не держать лишние ручки открытыми;
- `WebHidTransport.grantedDevices()` (разрешённые интерфейсы со служебной
  коллекцией) и `chooseDevices()` (окно выбора; пустой отклик -> второй заход без
  фильтров, а devices без 0xFFFF - уже ответ, второй раз не спрашиваем);
- `grabWebHid()` сначала прощупывает выданные разрешения, и только если все
  промолчали открывает выбор заново - раньше молчаливый, но разрешённый интерфейс
  был концом истории;
- `NoAnswerError`: короткая строка в статус (`Клавиатура не ответила ни на одном
  интерфейсе (38ee:0000, 38ee:0003)`), в диагностике - что делать (тумблер 2.4G,
  сопряжение с приёмником, а по Bluetooth канала нет вовсе);
- `deviceLabel`/`collSummary` - компактный `vid:pid [ffff:2/none]` для логов и
  обеих ошибок; `PROBE`/`BIND`/`ENV`-строки больше не съедаются 60-кадровым
  лимитом кадра (`.note` не участвует в обрезке), иначе «кто промолчал» исчезает
  из диагностики раньше, чем её успевают открыть.
Проверено headless на плате, где ПЕРВЫМ стоит разрешённый, но глухой интерфейс
(шестёрка нулей в ответ, как на живом борте): `PROBE 38ee:0002 -
молчит` -> `BIND 38ee:0001 - отвечает` -> «Подключено», открыт только живой
интерфейс. Тот же сценарий на задеплоенной старой сборке даёт ровно
`device did not answer 0x8f` - before/after на одном стабе. Молчат все ->
`NoAnswerError` с одним текстом ошибки; Bluetooth -> `NoVendorCollectionError`
без второго сообщения. 8 новых тестов (`tests/bind.test.ts`, `tests/transport.test.ts`).

## Привязка Snap глушила rapid trigger (2026-12-25)
Байт KEYMODE = `(mode & 0x7f) | fire<<7`, где `fire` - переключатель RT именно
этой клавиши (официальный `_magnetismModesOptionToNum(option, fire)`). Наш
`setSnapPair(a, b)` вызывался из UI без `fire`, то есть писал режим 7 без бита
0x80, а `clearSnapPair` писал 0. Итог: пользователь настроил RT, зашёл в SOCD
связать пару - и на этих двух клавишах режим выключился, при этом панель
продолжала показывать пороги RT как ни в чём не бывало.
Что сделано: `setSnapPair`/`clearSnapPair` читают KeyMode перед записью и
переносят бит `0x80` в новый байт (явный `fire: true/false` по-прежнему решает);
`fire` в сигнатуре больше не имеет дефолта `false` - его отсутствие теперь значит
«оставить как на клавише». Тесты: бит выживает после bind и unbind, чужая клавиша
без RT его не получает, `fire: false` по-прежнему глушит режим.
Рядом записано в README: живой дамп KEYMODE с этой клавиатуры нулевой, то есть
бит `fire` на заводе не выставлен, а кнопки для него в панели нет - пороги RT
пишутся, а включение режима страница пока не делает.

## Известные ловушки
- Картинка клавиш (0x8c) отвечает в тот же feature-буфер, куда лег запрос: читать только
  с `echoGuard` и верить перечитанному. Мок, который отвечает payload'ом сразу, - это
  не борт: он проглядел падение в браузере на 286 зелёных тестах.
- `window.__stale--` внутри сеттера, который сбрасывает «уже отвечено», обнуляет guard
  тестовой заглушки: счётчик и сброс состояния держать в разных местах.
- Панель рисует своё начальное состояние внутри `create*Panel(...)`, значит любой хук, который она
  вызывает на создании, должен быть готов к моменту объявления модуля: `visibleSlots`
  объявлена рядом с `view`, а не рядом с `deckTools`, иначе TDZ роняет весь `main.ts`
  (симптом - пустая страница и `status` не появляется никогда).
- `progress` в панели калибровки: ветку `arming` проверять **до** `!running && !last`,
  иначе во время арминга горит «Калибровка не запущена».
- В `tests/system-ui.test.ts` хук `firmware()` обязан смотреть на readiness, иначе «борт
  пропал, а версии остались» в тесте не воспроизводится.
- jsdom: `getAttribute('style')` у SVG-элемента возвращает `SVGAnimatedString`, не строку.
  Для проверок читать `(el as SVGGraphicsElement).style.display`.

## Профиль из подписи в контрол (2026-12-26)
- В шапке под словом «Профиль» лежал статический текст «Настройки клавиатуры» —
  ни `main.ts`, ни один тест его не касались: `#profile-header` был мёртвым
  элементом, а `docs/keyboard.md` обещал там «номер профиля». Человек тыкал в
  подпись, ничего не происходило, и профили считались отсутствующими.
- Теперь `src/ui/profile.ts`: ряд `[0][1][2][3]` в шапке. Нажатие =
  `AkkoClient.setActiveProfile()` (0x04 + сверка 0x84), без подтверждения чтения
  кнопка возвращает прежнее состояние и показывает причину. Пока борт не
  подключён, ряд виден и выключен: контроль заметен до подключения, а не после.
- Строка рядом с рядом живёт по одному правилу: сначала ответ на последнее
  нажатие (успех — 5 с, отказ — до следующего нажатия), потом постоянное
  высказывание: «не подключено», «профиль не читается» или «раскладка — в
  профиле 0». Успех уступает место предупреждению намеренно: иначе зелёная
  галочка навсегда закрыла бы тот случай, о котором и надо помнить.
- Одна цифра — несколько мест, которые не имеют права расходиться: `showProfile()`
  пишет строку «Профиль» в карточку устройства и перекрашивает ряд; обе кнопки
  переключения (шапка и «Раскладка») идут через `applyProfile()`, поэтому chip
  «Активный профиль» в раскладке и шапка двигаются вместе.
- Одинокий чип `2` в строке состояния убран: без подписи он читался как «2
  чего-то», а факт теперь назван словами. Снимок JSON берёт профиль из `state`,
  а не из текста чипа (`snapshotDevice`).
- Точку под цифрой получает единственный профиль, до которого редактор раскладки
  дотягивается: `MATRIX_PROFILE` (`src/protocol/keymap.ts`) — тот же байт профиля,
  что уходит в кадре 0x8a. Раньше и в кадре, и в текстах предупреждений стоял
  литеральный 0.
- Байт 1 в `SET_KEYMATRIX` — открытый вопрос: наш кадр кладёт туда слой, а
  официальный драйвер в `setKeyConfigSimple` кладёт `当前按键层`, который у него
  же играет роль профиля (`configs[i].profile`). Живые проверки били только по
  слою 0, где эти два прочтения дают один результат, так что различия никто не
  проверял. Нужен различающий прогон на живом борту: запись в слой 1 и чтение
  профиля 1, слоя 0.

## Подсветка: MAXSPEED и заливка поверх устаревшего стора (2026-12-28, важно!)
Два независимых бага, оба с живым симптома «через приёмник 2.4G».

**1. Заливка второй клавиши откатывала первую.** Симптом: борт красный, залили
клавишу A синим — горит; залили соседнюю B — A вернулась к красному, горит
ровно одна синяя. Причина не в радио как таковом, а в пути записи: `writePic`
брал base из кэша, `setLightPicBytes` писал ВСЕ 126 клавиш, а затем
`state.pic` перезаписывался СВЕЖИМ чтением всего стора. Любое запаздывание
ответа в этом втором чтении (реле 2.4G отвечает буфером) превращало кэш в
устаревший — и следующая заливка молча затирала предыдущую, причём верификация
проходила: борт честно хранил ровно то, что ему последних написали.
Что сделано:
- `setLightPicBytes(bytes, {pages})` — опция `pages` пишет только указанные
  байтовые страницы (0..6); незатронутые байты физически не могут быть испорчены.
  Верификация сверяет только записанные страницы.
- `setLightPicBytes` возвращает прочитанный и совпавший стор — вызывающий
  держит его как состояние борта; отдельное «перечитать после записи» убрано
  из writePic и восстановления снимка (это было второе шансом взять устаревший
  буфер).
- `writePic`: при пустом кэше читает борт заново (base из нулей красил весь
  борт чёрным), трогает только страницы затронутых слотов (слот из 3 байт может
  переходить границу страницы 56 — добавлены обе).
- Тесты: частичная запись, устаревший base вне затронутой страницы без потерь,
  возврат верифицированного стора, две соседние заливки подряд, слот на границе
  страниц (tests/light.test.ts, 5 новых).

**2. MAXSPEED был 3 вместо 4 — скорость эффектов жила со сдвигом на единицу.**
В выверенной цепочке J8(3800)→i(ca6eb213)→t(295b1b1f) класс `i` переопределяет
DAZZLE/NORMAL/COMMONCOLOR, но НЕ переопределяет MAXSPEED: он остаётся
классовым `t` значением **4**. MAXSPEED=3 существует только у `u0 extends i`
(ry5088_k0026) — другой модели; единица попала в LIGHT_MAX_SPEED по ошибке
атрибуции. Практика: наш speed=3 писал byte2=0, что официальный клиент читает
как 4; настройки скорости расходились с официальным приложением на 1 в обе
стороны. Исправлено LIGHT_MAX_SPEED=4, захват GET_LEDPARAM теперь декодируется
в speed=2 (byte2=2). Официальный UI берёт максимум слайдера из lightLayout
(maxSpeed=4 у ge) — наш слайдер тоже 0..4 и теперь кодируется без переполнения
byte2 (раньше speed=4 давал -1 → 255 на проводе).

## Как проверять изменения
- Сайт обновляется сам: push в `master` → CI → Pages, отдельного шага «выложить сайт»
  нет. Push только по HTTPS:
  `git push https://github.com/stelmakhdigital/akko-webdriver.git master`.
- Вкладку «Прошивка» не тестировать и не менять. Писать на клавиатуру в ходе проверки
  нельзя: она живёт на `?demo=1`, юнит/jsdom-тестах и headless на демо. Мост на
  127.0.0.1:3815 поднят для отладки: **страница без параметров
  (`http://127.0.0.1:5173/`) сама находит мост и подключается** (автопоиск), и борт
  получает набор GET’ов. По журналу моста видно, что прогон уходит чтениями
  (`8f/84/83/89/87/91/8a/8b/8c/e5/c5`) и без единой записи (`01/04/65/1b/...`).
