---
type: about
pageTitle: About
pageDescription: Learn about the Charleston Meshtastic community - our mission, how to get involved, and frequently asked questions
hero:
  title: About CHS Mesh
  subtitle: Building resilient, community-owned communication infrastructure in Charleston
  size: small
mission:
  heading: Our Mission
  intro: >-
    CHS Mesh is a volunteer-run community group dedicated to building and maintaining an open, decentralized mesh communication network across the Charleston, South Carolina area.
  leadIn: "We believe in the power of community-owned infrastructure. Our mesh network provides:"
  bullets:
    - title: Emergency resilience
      description: The mesh does not depend on cell towers or the internet. It does depend on relays and members' radios staying up, and it is not a substitute for 911
    - title: Privacy
      description: No accounts, no carrier, no central server. The public channel is readable by anyone with a radio; private channels use a key only you hand out
    - title: Accessibility
      description: Free to use with affordable hardware (about $30-75 to get started)
    - title: Education
      description: Learn about radio technology, networking, and open-source hardware
  outro: Whether you're interested in emergency preparedness, outdoor adventures, messaging without a carrier, or just love tinkering with technology, you're welcome here.
getInvolved:
  heading: Get Involved
  cards:
    - title: Join the Chat
      description: Connect with local mesh enthusiasts on Discord. Ask questions, share experiences, and stay updated.
      icon: chat
      cta:
        label: Join Discord
        href: '@links.discord'
        variant: primary
    - title: Attend a Meetup
      description: Meet other members in person, get help with your setup, and learn from experienced operators.
      icon: calendar
      cta:
        label: View Meetups
        href: /meetups/
        variant: primary
    - title: Run a Node
      description: Expand network coverage by setting up your own node. Even a simple client helps the mesh!
      icon: radio
      cta:
        label: Get Hardware
        href: /resources/
        variant: primary
community:
  heading: Our Community
  intro: >-
    CHS Mesh is run entirely by volunteers who are passionate about open communication technology. We're always looking for help with:
  roles:
    - name: Community Organizers
      description: Volunteers who help coordinate meetups and events
    - name: Technical Contributors
      description: Members who help with node setup and network planning
    - name: Content Creators
      description: Contributors who write guides and documentation
  ctaText: Interested in helping out?
  ctaLabel: Join our Discord and introduce yourself!
  ctaHref: '@links.discord'
faqs:
  - question: What is Meshtastic?
    answer: >-
      Meshtastic is an open-source project that turns affordable LoRa radios into mesh-networked communication devices. It allows text messaging, GPS location sharing, and telemetry data exchange without any cell service or internet connection.
  - question: Do I need a ham radio license?
    answer: >-
      No! Meshtastic operates on the 915 MHz ISM band in the US, which does not require a license. However, you must stay within FCC power limits (typically 1 watt or less depending on antenna gain).
  - question: How far can Meshtastic communicate?
    answer: >-
      Range depends heavily on terrain, antenna quality, and node placement. Typical urban range is 1-3 miles, but with elevated nodes and good line-of-sight, ranges of 10+ miles are common. The mesh network extends range by hopping messages through intermediate nodes.
  - question: What devices work with Meshtastic?
    answer: >-
      Popular devices include the Heltec V3, LilyGo T-Beam Supreme, LilyGo T-Echo and RAK WisBlock. Boards built on the nRF52 chip, such as the T-Echo and RAK WisBlock, run much longer on a battery than ESP32 boards like the Heltec and T-Beam. See our Resources page for specific recommendations.
  - question: How do I connect to the Charleston mesh?
    answer: >-
      Simply get a Meshtastic device, flash the latest firmware, and configure it for the default US settings. If you're in range of our network, you'll automatically connect! Join our Discord for help getting started.
  - question: Is the network private?
    answer: >-
      Not by default. The public channel uses a key that every Meshtastic radio has, so anyone with a radio can read it. Treat it as public. Direct messages are encrypted for the person you send them to, and you can add a private channel with its own key for family or friends. Your node name, and your position if you share it, appear on public maps, including our Network Status page. Sharing your position is optional.
  - question: Does this website track me?
    answer: >-
      We count visits with Umami, an open-source analytics tool we host ourselves. It sets no cookies, does not store IP addresses, and does not follow you to other sites. It records page views and a few actions: opening a submission form, submitting one, and clicking a link on the Resources page. If your browser sends Do Not Track or Global Privacy Control, the analytics script is not loaded at all. Our submission forms use Cloudflare Turnstile to block spam, which loads a script from Cloudflare on each page. Separately, the Network Status page shows nodes heard on the public LongFast channel; message text is never stored.
contactCta:
  heading: Have Questions?
  body: We're happy to help! Reach out on Discord.
  ctas:
    - label: Join Discord
      href: '@links.discord'
      variant: primary
---
