# TraceLens

Record an AI agent, change one step, and run it again from there.

When an agent gives a wrong answer, the cause is usually one step in the middle: a tool returned the wrong unit, an error message said nothing useful, a date was read the wrong way round. Running the whole agent again costs tokens, may repeat a refund, and may not even fail the same way. TraceLens replays everything up to that step from the recording, applies your change, and runs only what follows.

**Live: https://tracelens-replay.vercel.app** Three agents fail in front of you, and each run is a thread you can pull. Fix a step and watch the rest grow back. You can write your own fix, share it as a link, or open a run you recorded yourself.

## Use it

Python 3.10 or newer, no dependencies.

```
pip install git+https://github.com/gbabhi125-svg/tracelens
```

```python
import json
import tracelens as tl
from openai import OpenAI

def get_order(order_id):
    return {"order_id": order_id, "paid": 1499}

@tl.writes
def refund(order_id, amount):
    ...

def agent(t, task, instructions):
    client = tl.wrap(t, OpenAI())
    order = t.tool(get_order, order_id="4821")
    reply = client.chat.completions.create(model="gpt-4o-mini", messages=[
        {"role": "system", "content": instructions},
        {"role": "user", "content": task + json.dumps(order)},
    ])
    t.tool(refund, order_id="4821", amount=order["paid"])
    return reply.choices[0].message.content

store = tl.Store("traces.db")
run = tl.record(agent, {"task": "Refund my lamp", "instructions": "Be brief."}, store=store)

# What if the order had come back unpaid?
tl.fork(run, agent, edits={0: {"output": {"order_id": "4821", "paid": 0}}}, store=store)

# What if the instructions were different?
tl.fork(run, agent, params={"instructions": "Never refund without a photo."}, store=store)
```

`wrap` works with any client that has `chat.completions.create`. For anything else, use `t.model(name, fn, **input)`, `t.tool(fn, **input)`, or `await t.acall(...)`.

Read runs in the terminal:

```
tracelens ls
tracelens show 3f2a
tracelens diff 3f2a 91bc
```

## Turn a run into a test

```
tracelens export 3f2a > tests/refund.json
tracelens check tests/refund.json myapp.agent:agent
```

`check` runs today's agent code against the recording and fails at the first call that differs. No model or tool runs for real, so it is free and gives the same result every time.

## What a replay runs for real

| Call | What happens |
|---|---|
| Same input as in the recording | Answered from the recording, including errors |
| Not in the recording | Runs for real |
| A write (`@tl.writes`) that already happened | Never repeated |
| A new write | Blocked, unless you pass `allow_writes=True` |
| A read, after the replay has made a new write | Runs for real |
| A tool named in `rerun={"get_order"}` | Runs for real, for when you have fixed that tool |

Reads come from the recording even after your change. Reading again would show today's data, with the first run's own refund already in it, and that answers a different question.

## Stopping a stuck agent

`tl.Limits(same_call=3, steps=50, tokens=None, seconds=None)` ends a run that repeats itself or runs too long. Agents often wrap tools in `except Exception`, which would catch an ordinary error and carry on, so the stop signal is a `BaseException`.

## Masking

API keys, email addresses and phone numbers written with a country code are masked before anything is stored. Masked runs still replay: the agent gets `[email]` back, passes `[email]` on, and that matches the recording. A step that then runs for real receives the mask, so pass your own `masking` function, or `masking=None`, if you need the real value. Names, addresses and other formats are not detected.

## Cost

Recording adds about 75 microseconds to a call and replaying one takes about 15, measured with 2 KB answers over 1,000 steps on a 2 core Linux machine.

## Limits

- Streams are not recorded. Calls with `stream=True` raise an error.
- Only calls made through the session are recorded. If the agent also uses the clock or random numbers, pass those in as tools, or the replay will differ.
- Answers are stored as JSON, so tuples come back as lists. The agent sees the same JSON form while recording, which keeps both runs alike.
- After a change, new model calls are as random as the model is.
- Limits are checked before each call. A call that hangs is not interrupted.

## The live page

The thread is drawn with WebGL2, straight from the run: a loop is a knot, a wrong number swells, a lost answer thins to nothing. Browsers without WebGL get a simpler drawing. A run opened from a file is read in the browser and never uploaded.

The page runs real agent loops and real tools on sample data. Without a key, the model is a small set of rules in `api/scenarios.py`, so every visitor sees the same failures. With `GROQ_API_KEY` set on the server, visitors can switch to a real model, with a limit for each visitor.

To run it yourself:

```
pip install -r api/requirements.txt uvicorn
uvicorn index:app --app-dir api --port 8000
npm install && npm run dev
```

## Tests

```
pip install pytest httpx -r api/requirements.txt
pytest
```

MIT licence. Built by [G B Abhilash](https://gbabhilash-portfolio.vercel.app).
