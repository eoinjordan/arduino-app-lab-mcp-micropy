# arduino-app-lab-mcp-micropy

[![CI](https://github.com/eoinjordan/arduino-app-lab-mcp-micropy/actions/workflows/ci.yml/badge.svg)](https://github.com/eoinjordan/arduino-app-lab-mcp-micropy/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/eoinedge-arduino-app-lab-mcp-micropy)](https://www.npmjs.com/package/eoinedge-arduino-app-lab-mcp-micropy)
[![License: MIT](https://img.shields.io/badge/license-MIT-orange)](LICENSE)
[![node](https://img.shields.io/node/v/eoinedge-arduino-app-lab-mcp-micropy)](package.json)

Agentic HTTP/MCP bridge for MicroPython boards using **`micropython.js`** — the same serial REPL library that [Arduino Lab for MicroPython](https://labs.arduino.cc/en/labs/micropython) IDE uses internally.

No `mpremote` required. Connects directly to the board's serial REPL over `serialport`, keeps the connection alive across calls, and exposes a full REST API for running code, managing files, and controlling the board.

## Install & run

```bash
npm install
npm start
# → http://127.0.0.1:3096
```

## API

All responses: `{ "ok": true, "requestId": "…", "action": "…", … }` or `{ "ok": false, "error": "…" }`.

| Method | Path | Body / Params | Description |
|--------|------|---------------|-------------|
| GET | `/health` | — | Service status + detected boards |
| GET | `/actions` | — | List all 17 actions |
| GET | `/boards` | — | List connected MicroPython boards |
| POST | `/connect` | `{ "device": "COM4" }` | Open serial connection to board |
| POST | `/disconnect` | `{ "device": "COM4" }` | Close serial connection |
| POST | `/run` | `{ "code": "print(42)" }` or `{ "file": "main.py" }` | Run code / workspace file on board |
| POST | `/exec` | `{ "file": "main.py" }` | Execute file from workspace or board FS |
| POST | `/eval` | `{ "expression": "1+1" }` | Evaluate expression, return result |
| POST | `/stop` | `{ "device": "auto" }` | Keyboard interrupt (Ctrl+C) |
| POST | `/reset` | `{ "device": "auto" }` | Hard reset the board |
| POST | `/upload` | `{ "file": "main.py", "dest": "main.py" }` | Copy workspace file → board |
| POST | `/save_file` | `{ "dest": "main.py", "content": "print(1)" }` | Write string content to board file |
| POST | `/download` | `{ "file": "main.py" }` | Copy board file → workspace |
| GET | `/ls` | `?dir=/&device=auto` | List board filesystem |
| DELETE | `/rm` | `{ "file": "old.py" }` | Remove file from board |
| POST | `/mkdir` | `{ "dir": "/lib" }` | Create directory on board |
| DELETE | `/rmdir` | `{ "dir": "/lib" }` | Remove directory from board |
| POST | `/rename` | `{ "from": "old.py", "to": "new.py" }` | Rename file on board |
| GET | `/file_exists` | `?file=main.py&device=auto` | Check if file exists on board |

### Device path

`"device": "auto"` (default) picks the first board with a `vendorId/productId`. Or specify: `"device": "COM4"` (Windows), `"device": "/dev/ttyACM0"` (Linux/Pi).

Connections are **kept alive** between calls — no reconnect overhead per request.

## Examples

```bash
# List detected boards
curl http://127.0.0.1:3096/boards

# Connect to a board
curl -X POST http://127.0.0.1:3096/connect \
  -H "Content-Type: application/json" \
  -d '{"device":"COM4"}'

# Run code
curl -X POST http://127.0.0.1:3096/run \
  -H "Content-Type: application/json" \
  -d '{"code":"import sys; print(sys.version)","device":"COM4"}'

# Write main.py to board
curl -X POST http://127.0.0.1:3096/save_file \
  -H "Content-Type: application/json" \
  -d '{"dest":"main.py","content":"from machine import Pin\nled=Pin(13,Pin.OUT)\nled.on()","device":"COM4"}'

# List files
curl "http://127.0.0.1:3096/ls?dir=/&device=COM4"
```

## Environment

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3096` | HTTP port |
| `APPLAB_DEVICE` | `auto` | Default serial port |
| `APPLAB_WORKSPACE` | `./workspace` | Local workspace for file operations |
| `APPLAB_RUN_TIMEOUT_MS` | `30000` | Timeout for run/upload/download |
| `APPLAB_EXEC_TIMEOUT_MS` | `10000` | Timeout for eval/ls/exec |
| `LOG_REQUESTS` | `0` | Set `1` to log every request |

## Docker

```bash
docker build -t eoinedge/arduino-app-lab-mcp-micropy:latest .
docker run --rm --network host \
  -e PORT=3096 \
  --device /dev/ttyACM0 \
  -v $(pwd)/workspace:/workspace \
  eoinedge/arduino-app-lab-mcp-micropy:latest
```

## How it works

```
Agent → HTTP POST → arduino-app-lab-mcp-micropy → micropython.js
                                                       ↓
                                              serialport (115200 baud)
                                                       ↓
                                           MicroPython Raw REPL
                                                       ↓
                                           Board (UNO R4, Pico, ESP32…)
```

Uses the same `micropython.js` library bundled inside the Arduino Lab for MicroPython Electron IDE — vendored from `Arduino.Lab.for.MicroPython-win_x64/resources/app.asar`.

## Boards

Arduino UNO R4 Minima/WiFi (with MicroPython firmware), Nano RP2040 Connect, Portenta H7, GIGA R1, Raspberry Pi Pico/W, ESP32, ESP8266 — any board with a MicroPython REPL accessible over serial.

## License

MIT © Eoin Jordan
