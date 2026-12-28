# TraceLens

Your AI agent did something wrong. See every step it took, change one, and run it again from there. No code changes, and nothing leaves your machine.

![A run is drawn as a rope tied in a knot. It is cut, one answer is changed, and it grows back and writes the refund.](https://raw.githubusercontent.com/gbabhi125-svg/tracelens/main/docs/demo.gif)

**Nothing to install:** paste your agent's messages at **https://tracelens-replay.vercel.app/#check** and see where it went wrong. They are read in your browser and never uploaded.

To change a step and run it again, use the command. This tries it on an agent that gets stuck. It needs Python 3.10 or newer, no key and no account:

```
uvx --from git+https://github.com/gbabhi125-svg/tracelens tracelens demo
```

## Use it on your own agent

```
pip install git+https://github.com/gbabhi125-svg/tracelens

tracelens run -- python agent.py
tracelens open
```

`run` starts your program with its model calls going through a small server on your machine. `open` shows the run in your browser, where you can go to the step that went wrong, change what a tool or the model answered, and run it from there.

It works with any program, in any language, whose client reads `OPENAI_BASE_URL`, `GROQ_BASE_URL` or `ANTHROPIC_BASE_URL`. The official Python clients do, and are tested here with and without streaming. If one of these is already set, for example to a local Ollama at `http://localhost:11434/v1`, calls go on to that address.

## The same thing in the terminal

```
$ tracelens show 1e7a
  0  live      model  gpt-4o-mini        asks for get_order {"order_id": "#4821"}
  1  live      tool   get_order          {"error": "Order not found"}
  2  live      model  gpt-4o-mini        asks for get_order {"order_id": "#4821"}
  ...
look at step 1: get_order ran 5 times with the same input

$ tracelens replay 1e7a --set 1='{"error": "Order not found. Use digits only."}'
```

| Command | What it does |
|---|---|
| `tracelens run -- PROGRAM` | Records a program. `wrap` does the same |
| `tracelens open [ID]` | Shows a run in the browser and lets you change its steps |
| `tracelens replay ID --set 3=VALUE` | Runs it again with step 3 answering something else |
| `tracelens replay ID --system "..."` | Runs it again with other instructions |
| `tracelens replay ID --break 4=429` | Makes a model step fail once: `429`, `500` or `slow` (5 seconds). `--break 3=cut` cuts a tool's answer in half |
| `tracelens diff A B` | Shows what changed, word by word |
| `tracelens test ID` | Writes a pytest file that replays the run with no key and no network |
| `tracelens html ID > run.html` | One web page with the whole run in it, to attach to a bug report |
| `tracelens start` | Records programs you start yourself |

## What it watches for

- **Loops.** When a tool gives the same answer to the same input 5 times in a row, the next model call is refused, so it costs nothing. Change it with `--same-call`.
- **Spending.** `--max-tokens 50000` stops a run at that point. `--price 0.15,0.60` shows the cost, using your own price for a million tokens in and out.
- **Keys.** You are told when a request to the model holds something that looks like an API key. With `--block-keys` it is not sent.
- **Crowding.** You are told when one tool's answer is more than half of the next request.

## Tests from real runs

```
tracelens test 1e7a
pytest
```

The test runs your program against the recording. If your agent asks the model anything different, it fails and says where: `differs from step 4 of the recording at messages[3].content`. It costs nothing and gives the same result each time.

## How a replay works

Your program runs again from the start. Each model call that matches the recording is answered from it, for free. From your change onward the requests are different, so those go to the real model.

**Your tools run for real each time**, because they run inside your program and TraceLens only sees its model calls. If a tool sends money or email, use the Python library below, which never repeats a write.

## The Python library

Use this when you want the tools recorded too.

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

| Call | What happens |
|---|---|
| Same input as in the recording | Answered from the recording, including errors |
| Not in the recording | Runs for real |
| A write (`@tl.writes`) that already happened | Never repeated |
| A new write | Blocked, unless you pass `allow_writes=True` |
| A read, after the replay has made a new write | Runs for real |
| A tool named in `rerun={"get_order"}` | Runs for real, for when you have fixed that tool |

Reads come from the recording even after your change. Reading again would show today's data, with the first run's own refund already in it, and that answers a different question.

`tl.Limits(same_call=3, steps=50, tokens=None, seconds=None)` ends a run that repeats itself or runs too long. Agents often wrap tools in `except Exception`, which would catch an ordinary error and carry on, so the stop signal is a `BaseException`.

`tracelens export ID > run.json` and `tracelens check run.json myapp.agent:agent` fail at the first call that differs. No model or tool runs for real.

## Privacy

Everything is kept in one SQLite file, `traces.db`, in the folder you run it from. It holds your prompts, so do not commit it. Login headers are never stored. API keys, email addresses and phone numbers written with a country code are masked before anything is saved. Names, addresses and other formats are not detected.

A masked run still replays, but your program then gets `[email]` where the address was. Use `--no-mask` if it needs the real value.

A run file from someone else is only read, never run: `replay` asks you which program to start.

## Speed

With a provider on the same machine, a call takes 0.5 ms longer through TraceLens for a 2 KB request, 2.4 ms for 40 KB and about 30 ms for 400 KB. Streams are passed on as they arrive. Measured on a 2 core Linux machine.

## Limits

- Programs that set the provider's address in code are not recorded until they read it from the variable.
- Google's own format and MCP traffic are not recorded. Gemini works through its OpenAI style address.
- A prompt that holds the time or a random number is different on each run, so it will not match the recording. TraceLens tells you which field it was.
- After a change, new answers are as random as the model is.
- The browser view shows 60 steps. For a longer run it shows the part around the problem, and `tracelens show` prints all of it.
- The Python library does not record streams. `tracelens run` does.

## The live page

The page runs real agent loops and real tools on sample data. Without a key, the model is a small set of rules in `api/scenarios.py`, so every visitor sees the same failures. The rope is drawn with WebGL2 from the run itself. A loop is a knot, and a run that reached an answer writes it. Swipe across the rope to cut it, or press `c`. The arrow keys go through the steps. With the sound on, each kind of step has its own note, so a loop sounds like a stuck record.

The checker reads chat completions, responses and messages formats, LangChain message lists, and logs with one JSON object per line. It looks for repeated calls, errors, empty answers and very large answers. It cannot tell whether an answer is true.

## Work on it

```
pip install -e . pytest httpx openai groq anthropic -r api/requirements.txt uvicorn
pytest
npm run test:import

uvicorn index:app --app-dir api --port 8000
npm install && npm run dev      # the live page
npm run viewer                  # rebuilds tracelens/viewer.html
```

MIT licence. Built by [G B Abhilash](https://gbabhilash-portfolio.vercel.app).
