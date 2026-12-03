---
title: "Settings Explained"
description: "Step 5 of 5. What each setting on your radio does, which ones the Charleston mesh needs, and which to leave alone."
difficulty: beginner
category: getting-started
order: 5
readingTime: 12
prerequisites:
  - The antenna attached to the radio before you power it on
  - A radio paired with the Meshtastic app on your phone
lastUpdated: 2026-12-02
handbook: true
meshSettings: true
---

This guide explains the settings behind [Join the Charleston Mesh](/guides/join-the-charleston-mesh/): what each one does, what the local mesh needs it set to, and which ones to leave alone. If your radio is not paired with the app yet, start with that guide. It covers pairing, including the PIN, and checking that you are heard.

## Essential settings

### Region

**Set this before anything else.** A radio on the wrong region can transmit on frequencies that are not legal here, and a new radio does not transmit at all until a region is set.

1. Go to **Settings** > **LoRa**
2. Set **Region** to the one in the settings card above
3. This configures the correct frequency and power limits

### User info

1. Go to **Settings** > **User**
2. Set your **Long Name**: Something identifiable (e.g., "Chris - Downtown")
3. Set your **Short Name**: 4 characters max (e.g., "CHAS")

### Device role

For most users:

1. Go to **Settings** > **Device**
2. Set **Role** to **Client** (default)

Stay on **Client**. Do not pick **Router** because it sounds helpful: a router in an ordinary spot talks over better-placed nodes and makes the mesh worse for everyone nearby. The other roles are for fixed nodes in particular places; [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/#choosing-a-role) explains when each one is right.

## Charleston network settings

The settings the local mesh uses are in the settings card above, which is kept up to date in one place. In short, the Charleston-area mesh runs on Meshtastic's public defaults.

### Primary channel

1. Go to **Channels**
2. Confirm the primary channel matches the card: default name, default key
3. In **Settings** > **LoRa**, confirm the preset matches the card as well. Do not assume: firmware 2.8 starts new US radios on LongTurbo, and a radio on another preset hears nobody here

Do not rename the primary channel. A renamed primary is a different channel, and your radio drops off the public mesh. Add private channels as secondary channels instead.

### Position sharing (optional)

If you want to share your location:

1. Go to **Settings** > **Position**
2. Enable **Position Broadcast**
3. Set **Position Broadcast Interval** (900 seconds is the default)
4. Leave **Smart Position** on to reduce unnecessary broadcasts
5. Choose how precise the shared location is in the primary channel's settings

**Privacy note**: Your position will be visible to others on the mesh and on public maps. A new radio starts on a coarse setting, a couple of miles, but check what yours is set to. Pick a coarse one for a radio that stays at home, or leave position off.

## Battery, Bluetooth and display

### Battery settings

Leave **Power Saving** (under **Settings** > **Power**) turned off on a radio you use with your phone. It switches off Bluetooth and the screen to save power, so the app cannot connect until you press the radio's button to wake it. It is meant for unattended nodes such as solar relays.

To make a battery last longer, shorten the screen timeout and turn GPS off on a radio that stays in one place. If it still runs flat quickly, see [My battery dies too quickly](/troubleshooting/#battery-drain).

### Bluetooth settings

1. **Settings** > **Bluetooth**
2. Keep **Bluetooth Enabled** on if using frequently
3. Consider pairing PIN for security

### Display settings (if applicable)

1. **Settings** > **Display**
2. Adjust **Screen On Duration**
3. Leave the automatic screen carousel off. It keeps waking the screen, which drains the battery

## Common issues

For a problem that the quick checks below do not solve, the [step-by-step troubleshooter](/troubleshooting/) asks one question at a time until it finds the cause.

### "No nodes visible"

- Normal for the first 15 to 30 minutes, or if you're the only one nearby. Give it an hour before deciding something is wrong
- Check that region is set correctly
- Verify antenna is connected properly
- Try repositioning (near window, higher location)
- Still nothing? [Work through every check in order](/troubleshooting/#no-nodes)

### "Messages not sending"

- Check channel settings
- Verify region configuration
- Check the app is still connected to the radio (the radio itself has no airplane mode, but turning off the phone's Bluetooth disconnects it)
- Still failing? [Troubleshoot message delivery step by step](/troubleshooting/#messages-not-delivered)

### "Radio disconnects frequently"

- Check Bluetooth stability
- Update app to latest version
- Try "forgetting" and re-pairing the radio
- Can't connect at all? [Troubleshoot the app connection step by step](/troubleshooting/#app-wont-connect)

### "Position not updating"

- Ensure GPS has a fix (may take several minutes first time)
- Check that position sharing is enabled
- Verify GPS antenna connection (T-Beam and similar)

## Next steps

Your radio is set up. Here's what to do next:

1. **Explore the area** - Walk around and see who you can reach. The [Network Status](/status/) page shows where nodes are heard
2. **Join our [Discord](https://discord.gg/8Btn3fck2U)** - Connect with local users. Meetups are announced there first
3. **Get more range** - [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) covers height and placement, and [Choosing and Fitting an Antenna](/guides/antennas/) covers the antenna
4. **Learn the etiquette** - [Using the Mesh Day to Day](/guides/using-the-mesh/)
5. **Set up a family channel** - [Set Up a Private Channel](/guides/private-channels/)
6. **Get ready for storm season** - [Hurricane Season Preparedness](/guides/hurricane-preparedness/)
