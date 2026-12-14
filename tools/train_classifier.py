"""Train the tiny System 1 scam-triage classifier. Run: python tools/train_classifier.py

Hashed character 3-grams plus word features feed a logistic regression (numpy only, no
downloads). Training text is MADE UP: sentence templates below plus the team's made-up
scenarios in app/data/scenarios.json. It is a fast triage score, not proof, and its numbers
are not real-world accuracy. Output: app/js/engine/classifier-weights.js
"""

from __future__ import annotations

import json
import random
import re
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
BUCKETS = 2048
SEED = 13

SCAM_PARTS = {
    "open": [
        "Grandma, it's me.", "Hi Dad, I lost my phone.", "This is the Canada Revenue Agency.",
        "Immigration notice for your file.", "Your bank security team here.", "Hello, this is Service Canada.",
        "Congratulations, you were selected.", "I am calling from the courier company.", "Mom, I'm using a friend's phone.",
    ],
    "urgency": [
        "You must act right now.", "Do this within 24 hours.", "It is urgent, please hurry.",
        "Last chance before today ends.", "Reply immediately or it will be too late.",
    ],
    "threat": [
        "Otherwise you will be arrested.", "Your file will be cancelled and you will be deported.",
        "The police are on the way.", "Your account will be frozen today.", "A warrant has been issued.",
    ],
    "pay": [
        "Pay a $240 fee with gift cards.", "Send the money by e-transfer to this number.",
        "Put cash in an envelope and a courier will pick it up.", "Buy bitcoin and send the code.",
        "Pay the bail money now.", "Read me the numbers on the gift cards.",
    ],
    "secret": [
        "Do not tell anyone.", "Please don't tell Mom or Dad.", "Keep this between us.",
        "Do not talk to the bank about this.",
    ],
    "info": [
        "Send your SIN and date of birth to confirm.", "Tell me the code we just texted you.",
        "Confirm your card number and PIN.", "Share your passport photo to verify.",
    ],
    "link": [
        "Click http://bit.ly/pay-now to fix it.", "Open this link to claim your refund: example.invalid/pay.",
        "Log in at secure-bank-verify.example.invalid today.",
    ],
    "family": [
        "I've been in a crash and need help.", "I'm in jail and need bail money.",
        "I'm in trouble and I'm so embarrassed.",
    ],
}

HARMLESS = [
    "Your appointment is tomorrow at 3 pm. Reply C to confirm or call the clinic.",
    "Hi, are we still on for dinner on Friday? I can bring dessert.",
    "The library book you reserved is ready for pick up until Saturday.",
    "Your parcel was delivered to the front desk. No action needed.",
    "Reminder: the class starts at 10 am in room 204. Bring your notes.",
    "Thanks for your payment. This is your receipt for last month's rent.",
    "Happy birthday! Hope you have a great day with the family.",
    "Can you pick up milk and bread on your way home?",
    "Your statement is ready. You can view it any time in the official app.",
    "The meeting moved to Thursday. Here is the agenda for the team.",
    "I'll call you after work. Let me know if you need anything.",
    "Bus route 36 has a detour this weekend. Check the city website for details.",
    "Your prescription is ready at the pharmacy counter.",
    "We are open late on Friday. See you at the community centre.",
    "Mom, I'm at the station. My train is ten minutes late, see you soon.",
    "Hey, it's me. I borrowed Sam's charger, can I give it back tomorrow?",
    "The urgent care clinic is open until 9 pm if you need to be seen.",
    "Please remember to bring your ID to the appointment.",
    "Your order has shipped and should arrive on Tuesday.",
    "Grandma, thanks for the soup! We will visit on Sunday.",
]


def make_scam(rng: random.Random) -> str:
    keys = rng.sample(list(SCAM_PARTS), rng.randint(2, 5))
    keys.sort(key=lambda k: ["open", "family", "urgency", "threat", "pay", "info", "link", "secret"].index(k))
    return " ".join(rng.choice(SCAM_PARTS[k]) for k in keys)


def make_harmless(rng: random.Random) -> str:
    return " ".join(rng.sample(HARMLESS, rng.randint(1, 3)))


def features(text: str) -> list[int]:
    t = re.sub(r"\s+", " ", text.lower().strip())
    grams = {t[i : i + 3] for i in range(len(t) - 2)}
    grams |= {"w:" + w for w in re.findall(r"\w+", t)}
    out = []
    for g in grams:
        h = 0x811C9DC5
        for ch in g:
            h = ((h ^ ord(ch)) * 0x01000193) & 0xFFFFFFFF
        out.append(h % BUCKETS)
    return out


def matrix(texts: list[str]) -> np.ndarray:
    x = np.zeros((len(texts), BUCKETS), dtype=np.float32)
    for i, text in enumerate(texts):
        for idx in features(text):
            x[i, idx] = 1.0
    return x / np.maximum(1.0, np.sqrt(x.sum(axis=1, keepdims=True)))


def train(x: np.ndarray, y: np.ndarray, epochs: int = 400, lr: float = 1.2, l2: float = 1e-3):
    w = np.zeros(x.shape[1], dtype=np.float32)
    b = 0.0
    for _ in range(epochs):
        p = 1 / (1 + np.exp(-(x @ w + b)))
        grad = p - y
        w -= lr * (x.T @ grad / len(y) + l2 * w)
        b -= lr * grad.mean()
    return w, float(b)


def main() -> None:
    rng = random.Random(SEED)
    scams = [make_scam(rng) for _ in range(700)]
    harmless = [make_harmless(rng) for _ in range(700)]

    scenarios = json.loads((ROOT / "app/data/scenarios.json").read_text(encoding="utf8"))["scenarios"]
    extra = [(s["text"], 0 if s["expectedLevel"] == "no-signs-found" else 1) for s in scenarios]
    for text, label in extra * 30:  # small real-script sample, repeated so other scripts get some weight
        (harmless if label == 0 else scams).append(text)

    data = [(t, 1) for t in scams] + [(t, 0) for t in harmless]
    rng.shuffle(data)
    cut = int(len(data) * 0.8)
    train_set, test_set = data[:cut], data[cut:]
    x = matrix([t for t, _ in train_set])
    y = np.array([l for _, l in train_set], dtype=np.float32)
    w, b = train(x, y)

    xt = matrix([t for t, _ in test_set])
    yt = np.array([l for _, l in test_set])
    pred = (1 / (1 + np.exp(-(xt @ w + b)))) >= 0.5
    print(f"held-out (same templates, made-up): accuracy {np.mean(pred == yt):.3f}, "
          f"missed scams {int(np.sum((~pred) & (yt == 1)))}, false alarms {int(np.sum(pred & (yt == 0)))}")

    out = ROOT / "app/js/engine/classifier-weights.js"
    out.write_text(
        "// Generated by tools/train_classifier.py from made-up text. Do not edit by hand.\n"
        f"export const BUCKETS = {BUCKETS};\n"
        f"export const BIAS = {b:.4f};\n"
        "export const WEIGHTS = [" + ",".join(f"{v:.3f}".rstrip("0").rstrip(".") if v else "0" for v in w) + "];\n",
        encoding="utf8",
    )
    print("wrote", out.relative_to(ROOT))


if __name__ == "__main__":
    main()
