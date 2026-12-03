---
title: "Flashing Meshtastic Firmware"
description: "Step 3 of 5. How to put Meshtastic firmware on your radio with the web flasher. No coding needed."
difficulty: beginner
category: getting-started
order: 3
readingTime: 10
lastUpdated: 2026-12-02
handbook: true
prerequisites:
  - The antenna attached to the radio before it gets any power, USB included
  - A Meshtastic-compatible radio
  - USB cable (data capable, not charge-only)
  - Chrome or Edge browser (Web Serial is not supported in Firefox or Safari)
---

Flashing firmware is how you install or update the Meshtastic software on your radio. The web flasher does it from your browser, with no coding and no command line.

**You may not need to flash at all.** If your radio already runs Meshtastic, you can skip this guide. You can tell because it shows the Meshtastic logo when it powers on, or the Meshtastic app finds it over Bluetooth. Go straight to [Join the Charleston Mesh](/guides/join-the-charleston-mesh/), and come back here when you want to update.

## Before you start

### Attach the antenna first

**Attach the antenna before you power the radio on, and that includes plugging in the USB cable.** Transmitting without one can damage the radio chip.

### Check your USB cable

**A bad cable is the most common problem.** Many USB cables are charge-only and don't carry data. If your radio isn't detected:

1. Try a different cable
2. Use the cable that came with your radio
3. Test with a known data cable

### Identify your radio

Know exactly which radio you have:
- **Heltec V3** (not the V2)
- **LilyGo T-Beam** (note the version: Supreme, S3, etc.)
- **LilyGo T-Echo** (built on an nRF52 chip, so you install firmware by dragging a file onto it instead of clicking "Flash")
- **RAK WisBlock** (specify core module, e.g. RAK4631)
- **B&Q Station G2 / Nano G2 Ultra** (these two are flashed differently: the Station G2 like a Heltec or T-Beam, the Nano G2 Ultra by dragging a file onto it)

Pick the exact model in the web flasher and it shows the right steps for that radio. The drag-and-drop method is described under [Alternative methods](#alternative-methods) below.

Firmware for the wrong model can leave a radio that will not start.

## Flashing process

### Step 1: Open the web flasher

Go to [flasher.meshtastic.org](https://flasher.meshtastic.org) in Chrome or Edge.

### Step 2: Select your radio

1. Click "Select Device"
2. Choose your exact model from the list
3. If unsure, check the markings on your board

### Step 3: Connect your radio

1. Plug in your radio via USB
2. Click "Connect"
3. Select the correct serial port from the popup
   - Usually shows as "CP210x" or "CH340" or similar

**Radio not showing?**
- Try a different USB port
- Check your cable (see above)
- On Windows, you may need to install drivers

### Step 4: Flash the firmware

1. Select the firmware version. Pick the newest release marked **Beta**: despite the name, that is the stable line. Alpha releases are for testing new features
2. Click "Flash"
3. Wait for the process to complete (1-3 minutes)
4. Do not unplug the radio while it is flashing

### Step 5: Verify

After flashing:
1. Your radio should restart by itself
2. The screen (if your radio has one) should show the Meshtastic logo
3. It will then display the firmware version and node info

A radio with no screen gives no sign on its own. Open the Meshtastic app and check that it finds the radio.

## Troubleshooting

These are flashing problems. If the radio flashed fine but will not connect to the app or cannot see other nodes, use the [step-by-step troubleshooter](/troubleshooting/).

### "No device found"

1. **Try a different cable** - Most common issue
2. **Install drivers** - macOS and Linux include CH340 support out of the box, and Windows 10/11 usually fetches the driver through Windows Update the first time you plug the board in. Only install a driver if your board still isn't detected:
   - [CP210x drivers (Silicon Labs)](https://www.silabs.com/software-and-tools/usb-to-uart-bridge-vcp-drivers)
   - [CH340 drivers (WCH, the chip vendor)](https://www.wch-ic.com/products/CH340.html) - the product page links the Windows, macOS, and Linux packages separately
3. **Try a different USB port** - Front ports are sometimes unreliable
4. **Restart your browser** - Web Serial can be finicky

### "Flash failed" or "Write error"

1. Hold the BOOT button while connecting
2. Try flashing again
3. If it keeps failing, use the recovery steps below

### Radio won't start

1. Hold BOOT button
2. Press and release RESET while holding BOOT
3. Release BOOT after 2 seconds
4. Try flashing again

### Wrong firmware flashed

If you flashed firmware for a different model:
1. Your radio may not start properly
2. Use the recovery steps above
3. Flash the correct firmware

## Alternative methods

### Install script (command line, ESP32 radios only)

For advanced users, or if the web flasher fails. This works only on ESP32-based radios such as the Heltec V3 and T-Beam. For nRF52 radios, use the drag-and-drop method below.

Do not write firmware files to the radio by hand with `esptool`. An ESP32 radio needs several files written to the right places, and the wrong file in the wrong place leaves a radio that will not boot. Every firmware release includes a script that does it correctly, and refuses a file it should not write.

1. Set up Python and `esptool` as described in the official [Flashing with the CLI](https://meshtastic.org/docs/getting-started/flashing-firmware/esp32/cli-script/) page. On Linux and macOS the script also needs `jq`, and stops with a message if it is missing.
2. From the [current stable firmware release](https://github.com/meshtastic/firmware/releases/latest), open **Assets** and download the zip for your radio's chip, for example `firmware-esp32s3-…zip` for a Heltec V3. Unzip it.
3. Unplug any other USB serial devices, then plug in the radio.
4. Open a terminal in the unzipped folder and run the script, giving it the file for your board that ends in `.factory.bin`:

On Linux and macOS:

```bash
./device-install.sh -f firmware-BOARD-VERSION.factory.bin
```

On Windows:

```bat
device-install.bat -f firmware-BOARD-VERSION.factory.bin
```

Replace `BOARD` and `VERSION` with what is in the folder. For a Heltec V3 the file looks like `firmware-heltec-v3-2.7.26.54e0d8d.factory.bin`.

Things to know:

- The script erases the radio first, so its settings are lost. Set it up again afterwards.
- Only the `.factory.bin` file works with this script. The official page's example leaves `.factory` out of the name, but the script stops if the name does not end in `.factory.bin`.
- If more than one serial device is plugged in, add `-p` and the radio's port (for example `-p /dev/ttyUSB0` or `-p COM5`) so the script cannot touch the wrong one.

### nRF52 drag-and-drop

nRF52-based radios (T-Echo, RAK WisBlock, Nano G2 Ultra) need no flashing tool. Double-press the reset button and the radio shows up on your computer like a USB drive. Drag the firmware file, which ends in `.uf2`, onto that drive. The web flasher gives you the right file for your model.

## After flashing

Your radio now runs Meshtastic, but it still needs setting up:

1. **Connect the app** - Download the Meshtastic app (iOS/Android)
2. **Pair via Bluetooth** - Your radio shows up as "Meshtastic_XXXX"
3. **Initial setup** - Set your region (US), name, etc.

Continue to [Join the Charleston Mesh](/guides/join-the-charleston-mesh/), the ten-minute version with the settings the local mesh uses. [Settings Explained](/guides/initial-setup/) explains each setting in more detail.

## Keeping updated

Meshtastic releases updates regularly. To update:

1. Check [meshtastic.org](https://meshtastic.org) for new versions
2. Follow the same flashing process
3. Your settings are usually kept, but keep a copy of your private channel QR codes in case they are not

We recommend updating when:
- Security fixes are released
- You're having issues that might be firmware-related
- New features you want are available
