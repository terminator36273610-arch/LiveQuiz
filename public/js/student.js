const socket = io();
const params = new URLSearchParams(location.search);
const code = (params.get("code") || "").toUpperCase();
const $ = id => document.getElementById(id);
let selectedAvatar = "🌙";
let joined = false;
let answered = false;
let timerInterval = null;
let myName = "";

document.querySelectorAll(".avatar-choice").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".avatar-choice").forEach(x => x.classList.remove("selected"));
    button.classList.add("selected");
    selectedAvatar = button.dataset.avatar;
  });
});
function showCard(id) {
  ["joinCard","waitingCard","questionCard","finishedCard"].forEach(x => $(x).classList.toggle("hidden", x !== id));
}
if (!code) $("joinError").textContent = "افتح رابط الاختبار الذي أرسله الأستاذ أو امسح رمز QR.";
else {
  fetch(`/api/sessions/${code}`).then(r => r.ok ? r.json() : Promise.reject()).then(s => {
    $("quizName").textContent = `الاختبار: ${s.title || "اختبار مباشر"}`;
  }).catch(() => $("joinError").textContent = "رمز الاختبار غير صحيح أو الجلسة غير متاحة.");
}
$("joinForm").addEventListener("submit", e => {
  e.preventDefault();
  myName = $("studentName").value.trim();
  if (!myName || !code) return;
  socket.emit("session:join", {code, name:myName, avatar:selectedAvatar}, result => {
    if (!result?.ok) {
      $("joinError").textContent = result?.error || "تعذر الانضمام.";
      return;
    }
    joined = true;
    $("quizName").textContent = result.title;
    showCard("waitingCard");
  });
});
socket.on("session:state", state => {
  if (!joined || state.code !== code) return;
  $("waitingStudents").textContent = `عدد الطلبة المسجلين: ${state.students.length}`;
  if (state.status === "waiting") showCard("waitingCard");
  if (state.status === "paused") {
    showCard("questionCard");
    $("answerFeedback").textContent = "توقف الاختبار مؤقتاً من طرف الأستاذ.";
  }
  if (state.status === "finished") showCard("finishedCard");
});
socket.on("question:started", data => {
  if (!joined) return;
  answered = false;
  showCard("questionCard");
  $("questionNumber").textContent = `السؤال ${data.index+1} من ${data.total}`;
  $("questionText").textContent = data.question.text;
  $("answerFeedback").textContent = "";
  $("answerFeedback").className = "feedback";
  const container = $("answerOptions");
  container.innerHTML = "";
  data.question.options.forEach((option, index) => {
    const button = document.createElement("button");
    button.className = "answer-option";
    button.textContent = option;
    button.addEventListener("click", () => submitAnswer(index, button));
    container.appendChild(button);
  });
  startTimer(data.endsAt);
});
socket.on("question:resumed", data => startTimer(data.endsAt));
function startTimer(endsAt) {
  if (timerInterval) clearInterval(timerInterval);
  const update = () => {
    const seconds = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    $("timer").textContent = `${seconds} ث`;
    if (seconds <= 0) clearInterval(timerInterval);
  };
  update();
  timerInterval = setInterval(update, 250);
}
function submitAnswer(index, button) {
  if (answered) return;
  answered = true;
  document.querySelectorAll(".answer-option").forEach(x => x.disabled = true);
  button.classList.add("selected");
  socket.emit("student:answer", {optionIndex:index}, result => {
    if (!result?.ok) $("answerFeedback").textContent = result?.error || "لم يتم إرسال الإجابة.";
  });
}
socket.on("answer:feedback", result => {
  $("answerFeedback").textContent = result.message;
  $("answerFeedback").classList.add(result.correct ? "good" : "bad");
});
socket.on("question:result", result => {
  if (!joined) return;
  const correct = result.counts[result.correctIndex]?.option || "";
  $("answerFeedback").textContent = `انتهى السؤال. الإجابة الصحيحة: ${correct}`;
});
socket.on("session:finished", board => {
  if (!joined) return;
  showCard("finishedCard");
  const mine = board.find(x => x.name === myName);
  $("myFinalResult").innerHTML = mine
    ? `<h2>${mine.correct} / ${mine.total}</h2><p>${mine.percentage}% إجابات صحيحة</p>`
    : "<p>شكراً لمشاركتك.</p>";
  $("studentLeaderboard").innerHTML = "<h3>الترتيب النهائي</h3>" + board.map((x,i) =>
    `<div class="leader-row"><span>${i+1}. ${escapeHTML(x.name)}</span><b>${x.correct}/${x.total}</b></div>`
  ).join("");
});
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
