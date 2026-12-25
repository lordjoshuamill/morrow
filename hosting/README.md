# Your own model for Morrow, on Modal

`morrow_model.py` puts one open model, [Qwen3.6 35B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B-FP8) (Apache 2.0), on one GPU in your own [Modal](https://modal.com) account. Morrow sorts, drafts, translates and answers with it, and your computer doesn't run a model at all.

- **You pay for time, not emails.** Modal bills the seconds the GPU runs. It sleeps a minute after the last request and never runs more than one GPU.
- **It is private.** Only someone with your proxy token gets an answer, and the emails aren't written to Modal's logs.

## Set it up

```bash
pip install modal
modal setup
modal run hosting/morrow_model.py::download
modal deploy hosting/morrow_model.py
```

The first command after `setup` saves the model to your Modal storage once (35 GB). The second prints an address that ends in `modal.direct`.

Then, in Morrow, open **Settings > AI > Online AI**, pick **Modal**, paste a [proxy token](https://modal.com/settings/proxy-auth-tokens) and that address, and press **Connect**. The very first start takes about five minutes, because Modal saves a picture of the running model to start from.

Set a spend limit under **Usage & Billing** on modal.com, so a mistake can't cost more than you want.

## What it measured, on December 25, 2026

| | |
|---|---|
| GPU | L40S with 48 GB, $1.99 an hour, the cheapest on Modal that this model fits on. With memory, about $2.40 an hour |
| Waking up | 30 to 45 seconds. About 5 minutes the very first time after a deploy |
| Sorting | 2 to 3 seconds an email, or 12 emails in 7 seconds when they go together, which is how Morrow sends them |
| One batch | About 2 minutes of GPU time, with waking up and the minute before it sleeps |
| Modal's $30 monthly free credit | About 11 hours a month, or 22 minutes a day, after storing the model (at most $3.30 a month) |

Four batches a day take about 8 of those 22 minutes. The rest is for drafts, summaries and Ask: about 7 separate wake-ups a day. While it is awake, more questions cost only the seconds they take.

Take it down with `modal app stop morrow`, and delete the saved model with `modal volume delete morrow-model`.
