## What you get

Mention your bot in Discord, such as `@NightShift what are you working on?`, and it replies with what Night Shift has done, is doing or has queued. It can say how one issue or pull request is coming along, what finished this week, what failed and why, and what is waiting for you.

It only knows about work. It can't start, change or cancel anything, and it declines every other kind of question. It answers about **the project the pipeline is in**: add it once to each project you want to ask about, each with its own channel.

## How it works

1. **@NightShift in Discord** hears about a message that mentions the bot within seconds, over a connection the bot keeps open to Discord. It also checks the channel every 30 seconds, which catches anything missed while that connection was down. Answering one of its replies with the ping left on counts too, so you can ask a follow-up.
2. **React with 👀** puts 👀 on the message, so whoever asked can see it was noticed. If Discord doesn't allow the reaction, the question is answered without it.
3. **About Night Shift's work?** has AI decide whether the message asks about Night Shift's work. If it doesn't, **Say it can't help** posts a fixed sentence and nothing is looked up.
4. **Look up the work** reads the project's work from Night Shift itself: what is being worked on, queued or waiting, what ended in the last 14 days, and any item the question names by number or by words in its title, however old. Work that a pipeline has found but not taken in yet, because it is at its **Most items at once**, is listed as queued.
5. **Write the answer** has AI answer from that and nothing else. It has no tools and no connections. Its **Model class** is **Quick answers**, because a small, cheap model writes these answers well.
6. **Reply with the answer** replies to the message that asked.
7. **Take the 👀 away** removes the reaction after either reply.

### What it can and can't tell

The look-up holds titles, links, pipeline and step names, times, how items ended, why one failed or is waiting, and links to what was made, such as pull requests. It doesn't hold the text of issues, prompts, AI output, the questions Night Shift asks you, or costs.

It doesn't know about work no pipeline has found yet, such as an issue that is missing the label your trigger looks for. It leaves out test items, other projects, and the questions people ask the bot.

## Who can see the answers

Replies are posted **without asking you first**: a chatbot that waits for an OK can't chat. So everyone who can read the channel can read titles and links from this project, including those from private repos. Use a private channel if that matters.

Anyone who can write in the channel can ask. Each question costs a very small AI call to sort it and, when it's about work, a larger one to write the answer: that one reads the whole look-up, often 15,000 to 20,000 tokens. It uses the first model of **Quick answers** in Settings → AI, so give that job a small one; until you do, it uses the one for **Most work**. To limit who can ask, open the trigger and fill in **Only these people**. The pipeline answers at most three questions at once; the rest wait their turn.

## When it asks you

Never, in normal use. If a step fails, for example because the AI provider is down for a long time or the bot lost access to the channel, the question comes to **Needs you** like any other failure. The 👀 stays on the message until the reply is posted or you cancel the item.

## Set it up

1. **Make the bot.** At [discord.com/developers/applications](https://discord.com/developers/applications), press New Application and call it `NightShift`: that is the name people mention. On its Bot page, check that **Username** is `NightShift` too, because it can differ from the application's name; then press Reset Token and copy the token. It needs none of the Privileged Gateway Intents.
2. **Add it to your server.** Under OAuth2 → URL Generator, tick `bot`, then View Channels, Send Messages, Read Message History and Add Reactions. Open the URL it makes and choose your server.
3. **Connect it.** In Night Shift, go to Settings → Connectors, add Discord (or open the one you have), and paste the token as `botToken`. The webhook URL is only for notices, so it can stay empty. **Test** says which bot it is signed in as.
4. **Add this sample** to the project you want to ask about, with that connection, and pick the channel from the list. A private channel is listed only once the bot is added to it: in Discord, **Edit Channel → Permissions → Add members or roles**, choose the bot, and allow the same four permissions.
5. **Try it.** Start the pipeline and ask something in the channel. In the list Discord shows when you type `@`, pick the bot itself: the entry with its picture, under **Members**. The role of the same name isn't answered unless you turn on **Message Content Intent** on the bot's Bot page, because Discord sends it without the question. If only the role is listed, right-click the bot in the member list, choose **Change Nickname**, and type `NightShift`. The first check also answers mentions from the last 24 hours that got no reply; **Look back (hours)** on the connection changes that.

## Change it

- **Use Slack too, or instead.** Add a trigger that watches your Slack connection, choose the channel, turn on **When the bot is mentioned**, and draw its line to **React with 👀**. Nothing else changes, because every reply and reaction goes back to where the question came from. Delete the Discord trigger if you don't want it.
- **Use another source.** Any trigger whose items can be replied to works the same way, such as GitHub issues with a `question` label. Only Slack and Discord take reactions: for any other source, delete **React with 👀** and **Take the 👀 away**, and draw the trigger's line to **About Night Shift's work?**.
- **Use another model.** For this step only, open **Write the answer** and pick one under **Try this model first**, or pick another **Model class**. To change it for every quick answer, change the **Quick answers** job in Settings → AI.
- **Use another emoji.** Change **Emoji** on both 👀 steps, to the same one.
- **Approve replies first.** Add an **Ask me** step between **Write the answer** and **Reply with the answer**.
- **Look further back.** Change **Finished in the last (days)** on **Look up the work**.
- **Change its manner.** The style and length are at the end of the prompt on **Write the answer**. Keep the rules above them: they are what keeps it to the facts.
