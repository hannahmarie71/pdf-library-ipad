const form = document.querySelector("#in"), word = document.querySelector("#word"), said = document.querySelector("#said"), button = form.querySelector("button");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  button.disabled = true; said.textContent = "";
  try {
    const r = await fetch("/api/signin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: word.value }) });
    if (r.ok) return location.replace("/");
    const d = await r.json().catch(() => ({}));
    said.textContent = r.status === 429 ? `Too many tries. Wait ${d.seconds > 90 ? `${Math.ceil(d.seconds / 60)} minutes` : `${d.seconds} seconds`}, then try again.` : r.status === 403 && d.error === "wrong" ? "That isn’t the password." : "That didn’t work. Try again.";
    word.select();
  } catch { said.textContent = "Your library isn’t answering. Is the computer it’s on awake?"; }
  button.disabled = false;
});
