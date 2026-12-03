---
title: "Using the Mesh Day to Day"
description: "Which channel to use for what, what the delivery marks under a message really mean, and how to be a good neighbor on a slow shared channel."
difficulty: beginner
category: network
order: 1
readingTime: 7
prerequisites:
  - A Meshtastic radio already set up on the Charleston mesh
lastUpdated: 2026-12-02
handbook: true
---

## Overview

Your radio is on the air and you can see other nodes. This guide covers what comes after: where to say what, how to tell whether a message got through, and the handful of habits that keep the mesh working for everyone.

One fact explains most of it. The whole Charleston mesh shares a single slow radio channel. Every message, position report and repeat from every node takes a turn on it. Airtime is the thing we are all sharing.

## Three places to talk

| Where | Who can read it | Use it for |
|---|---|---|
| **LongFast**, the public channel | Anyone with a radio, and anyone reading a public map or feed | Saying hello, asking if anyone is around, local information |
| **A private channel** | Only people you gave the key to | Family and group check-ins. See [Set Up a Private Channel](/guides/private-channels/) |
| **A direct message** | Only you and the one person you send it to | A conversation with one person |

Treat LongFast like a room full of strangers. Do not post addresses, travel plans or anything else you would not write on a postcard.

The community also keeps a chat channel of its own, so longer conversations do not fill the public one. Ask in the [Discord](https://discord.gg/8Btn3fck2U) for its settings.

## What the marks under a message mean

The app shows a status under each message you send. The wording below is from the current Android and iPhone apps; older versions used "Acknowledged" for the same idea.

| Status | What it means |
|---|---|
| **Sending...** | Your radio has the message and nothing has answered yet. |
| **Delivered to mesh** | On a channel: at least one other node heard your message and repeated it. |
| **Delivered to recipient** | On a direct message: the other person's radio confirmed it arrived. |
| **Relayed, not confirmed by recipient** | On a direct message: a node passed it along, but the recipient's radio has not confirmed it. |
| **Failed to deliver to mesh** | Your radio tried several times and nothing repeated it. |
| **Channel/key mismatch** | The channel name or key does not match at the other end. |

The one to understand is **Delivered to mesh**. It means one nearby node repeated your message. It does not mean a person read it, or that it travelled any further than that one node. On a channel, nothing tells you who received a message. The only proof is a reply.

A direct message is different: **Delivered to recipient** means their radio has it. Whether they have looked at their phone is another matter.

So:

- **To find out whether you can reach one person, send them a direct message,** not a channel message. This is Meshtastic's own advice for testing reach.
- **No reply does not mean it failed.** People leave radios on a shelf for days.
- **"Failed" usually means placement, not a fault.** Move the radio to a window or upstairs and try again. [My messages aren't getting through](/troubleshooting/#messages-not-delivered) works through the rest.

## Good habits on a shared channel

- **Keep messages short.** The limit is 200 bytes, which is about 200 plain characters; an emoji uses several. Shorter messages take less airtime and get through more often.
- **Go easy on tests.** One hello when you set up is welcome. A "test" every few minutes is not. To check a setting, message a friend directly.
- **React instead of replying** when a thumbs-up will do. A reaction uses less airtime than a text.
- **Leave the hop limit at 3.** Meshtastic's documentation is blunt about it: "Really, 3 is fine." A higher number does not carry your messages further here. It makes every one of them cost more airtime.
- **Stay on the Client role.** If you run more than one radio at home, leave one on Client and set the others to Client Mute, so they are not all repeating the same messages. [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/#choosing-a-role) explains the roles.
- **Leave settings you do not understand alone.** On a shared mesh a well-meant change can cost everyone else airtime.
- **Traceroute sparingly.** The radio allows one every 30 seconds for a reason.
- **Be careful with MQTT.** Sending internet traffic down onto the radio channel uses local airtime for every message. Do not turn on downlink for the public channel. If you want to run a gateway for the status page, ask in the Discord first.

## When someone is noisy or unwelcome

You can mute a channel, and you can ignore an individual node by pressing and holding it in the node list. Ignoring is local: it hides them from you and does not affect anyone else.

If a node seems to be misconfigured and flooding the channel, mention it in the [Discord](https://discord.gg/8Btn3fck2U). It is usually a new radio with a setting turned up, and its owner is usually glad to be told.

## In an emergency

The mesh is run by volunteers on hobby equipment. Delivery is never guaranteed, nobody is assigned to watch the channel, and it is not a way to reach 911. [Hurricane Season Preparedness](/guides/hurricane-preparedness/) covers what it can and cannot do after a storm, and how to plan check-ins with your family.

## Next steps

- [Set Up a Private Channel](/guides/private-channels/) for your household.
- [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) to reach more of the mesh from where you are.
- [Troubleshooting](/troubleshooting/) when something stops working.
