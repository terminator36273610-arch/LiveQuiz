
const socket = io();

const $ = id => document.getElementById(id);

let questionNumber = 0;
let activeCode = null;
let activeQuizTitle = "";
let questionDrafts = [];

const titles = {
  dashboard: "الرئيسية",
  builder: "إنشاء اختبار",
  quizzes: "اختباراتي",
  live: "الجلسة المباشرة"
};

// ==================================
// NAVIGATION
// ==================================

function openView(name) {
  document.querySelectorAll(".view").forEach(v => {
    v.classList.toggle("active", v.id === name);
  });

  document.querySelectorAll(".nav-link").forEach(b => {
    b.classList.toggle("active", b.dataset.view === name);
  });

  // viewTitle اختياري، لأنك حذفتِه من HTML
  if ($("viewTitle")) {
    $("viewTitle").textContent = titles[name] || "LiveQuiz";
  }

  if (name === "quizzes" || name === "dashboard") {
    loadQuizzes();
  }
}

document.querySelectorAll("[data-view]").forEach(b => {
  b.addEventListener("click", () => openView(b.dataset.view));
});

document.querySelectorAll("[data-open]").forEach(b => {
  b.addEventListener("click", () => openView(b.dataset.open));
});

// ==================================
// QUESTION BUILDER
// ==================================

function addQuestion(data = {}) {
  questionNumber++;

  const index = questionNumber;
  const options = data.options || ["", "", "", ""];

  const wrapper = document.createElement("div");

  wrapper.className = "question-editor";
  wrapper.dataset.question = "true";
  wrapper.dataset.radioGroup = "qgroup-" + index;

  wrapper.innerHTML = `
    <div class="section-head">
      <h4>السؤال ${document.querySelectorAll(".question-editor").length + 1}</h4>
      <button type="button" class="link-btn remove-question">
        حذف السؤال
      </button>
    </div>

    <label>
      نص السؤال
      <input
        class="q-text"
        required
        maxlength="500"
        placeholder="اكتب السؤال هنا"
        value="${escapeAttr(data.text || "")}"
      >
    </label>

    <div class="options-container"></div>

    <label>
      مدة هذا السؤال (بالثواني)
      <input
        class="q-duration"
        type="number"
        min="5"
        max="300"
        value="${data.duration || 30}"
        required
      >
    </label>

    <div class="question-tools">
      <button type="button" class="btn outline add-option">
        ＋ إضافة اختيار
      </button>
    </div>
  `;

  const container = wrapper.querySelector(".options-container");

  options.forEach((value, i) => {
    addOption(container, value, i === (data.correctIndex ?? 0));
  });

  wrapper.querySelector(".add-option").addEventListener("click", () => {
    if (container.children.length >= 6) {
      return alert("الحد الأقصى 6 اختيارات.");
    }

    addOption(container, "", false);
  });

  wrapper.querySelector(".remove-question").addEventListener("click", () => {
    wrapper.remove();
    renumberQuestions();
  });

  $("questionEditor").appendChild(wrapper);

  renumberQuestions();
}

function addOption(container, value = "", checked = false) {
  const row = document.createElement("div");

  row.className = "option-row";

  row.innerHTML = `
    <input
      class="option-text"
      type="text"
      required
      maxlength="200"
      placeholder="نص الاختيار"
      value="${escapeAttr(value)}"
    >

    <label class="correct-choice">
      <input type="radio" ${checked ? "checked" : ""}>
      صحيحة
    </label>
  `;

  const radio = row.querySelector('input[type="radio"]');

  radio.name =
    "correct-" + container.closest(".question-editor").dataset.radioGroup;

  container.appendChild(row);
}

function renumberQuestions() {
  document.querySelectorAll(".question-editor").forEach((el, i) => {
    const heading = el.querySelector("h4");

    if (heading) {
      heading.textContent = `السؤال ${i + 1}`;
    }
  });
}

// ==================================
// HTML ESCAPING
// ==================================

function escapeAttr(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

// ==================================
// ADD QUESTION BUTTON
// ==================================

$("addQuestion").addEventListener("click", () => {
  addQuestion();
});

// ==================================
// SAVE QUIZ
// ==================================

$("quizForm").addEventListener("submit", async e => {
  e.preventDefault();

  const questionElements = [
    ...document.querySelectorAll(".question-editor")
  ];

  const questions = questionElements.map(el => {
    const options = [
      ...el.querySelectorAll(".option-text")
    ].map(x => x.value.trim());

    const selected = [
      ...el.querySelectorAll('input[type="radio"]')
    ].findIndex(x => x.checked);

    return {
      text: el.querySelector(".q-text").value.trim(),
      options,
      correctIndex: selected,
      duration: Number(el.querySelector(".q-duration").value)
    };
  });

  if (!questions.length) {
    return alert("أضيفي سؤالاً واحداً على الأقل.");
  }

  if (questions.some(q => q.correctIndex < 0)) {
    return alert("حددي الإجابة الصحيحة لكل سؤال.");
  }

  if (questions.some(q => q.options.length < 2 || q.options.some(o => !o))) {
    return alert("يجب إدخال اختيارين على الأقل لكل سؤال.");
  }

  const title = $("quizTitle").value.trim();

  if (!title) {
    return alert("أدخلي عنوان الاختبار.");
  }

  try {
    const response = await fetch("/api/quizzes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        title,
        description: $("quizDescription")?.value.trim() || "",
        questions
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "تعذر حفظ الاختبار");
    }

    alert("تم حفظ الاختبار بنجاح.");

    $("quizForm").reset();
    $("questionEditor").innerHTML = "";
    questionNumber = 0;

    addQuestion();

    openView("quizzes");

  } catch (err) {
    alert(err.message || "حدث خطأ أثناء حفظ الاختبار.");
  }
});

// ==================================
// LOAD QUIZZES
// ==================================

async function loadQuizzes() {
  try {
    const response = await fetch("/api/quizzes");

    if (!response.ok) {
      throw new Error("تعذر تحميل الاختبارات");
    }

    const quizzes = await response.json();

    $("quizCount").textContent = quizzes.length;

    const makeCard = q => `
      <article class="quiz-card">
        <h3>${escapeAttr(q.title)}</h3>

        <p>${escapeAttr(q.description || "بدون وصف")}</p>

        <small>
          ${new Date(q.created_at).toLocaleDateString("ar-DZ")}
        </small>

        <div class="card-actions">
          <button
            class="btn gold"
            data-session="${q.id}"
            data-title="${escapeAttr(q.title)}"
          >
            إنشاء جلسة و QR
          </button>

          <button class="btn danger" data-delete="${q.id}">
            حذف
          </button>
        </div>
      </article>
    `;

    $("allList").innerHTML = quizzes.length
      ? quizzes.map(makeCard).join("")
      : '<div class="empty">لا توجد اختبارات محفوظة بعد.</div>';

    $("recentList").innerHTML = quizzes.length
      ? quizzes.slice(0, 3).map(makeCard).join("")
      : '<div class="empty">لم تنشئي أي اختبار بعد.</div>';

    document.querySelectorAll("[data-session]").forEach(b => {
      b.addEventListener("click", () => createSession(b.dataset.session));
    });

    document.querySelectorAll("[data-delete]").forEach(b => {
      b.addEventListener("click", () => deleteQuiz(b.dataset.delete));
    });

  } catch (err) {
    $("allList").innerHTML =
      '<div class="empty">تعذر الاتصال بالخادم.</div>';
  }
}

// ==================================
// DELETE QUIZ
// ==================================

async function deleteQuiz(id) {
  if (!confirm("هل تريد حذف هذا الاختبار؟")) {
    return;
  }

  try {
    const response = await fetch(`/api/quizzes/${id}`, {
      method: "DELETE"
    });

    if (!response.ok) {
      throw new Error("تعذر حذف الاختبار.");
    }

    loadQuizzes();

  } catch (err) {
    alert(err.message);
  }
}

// ==================================
// CREATE LIVE SESSION
// ==================================

async function createSession(quizId) {
  try {
    const response = await fetch("/api/sessions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        quizId: Number(quizId)
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "تعذر إنشاء الجلسة.");
    }

    activeCode = data.code;

    activeQuizTitle =
      document.querySelector(`[data-session="${quizId}"]`)?.dataset.title
      || "الاختبار";

    $("sessionCode").textContent = data.code;
    $("sessionTitle").textContent = activeQuizTitle;
    $("joinUrl").textContent = data.joinUrl;
    $("qrImage").src = `/api/sessions/${data.code}/qr`;

    $("liveEmpty").classList.add("hidden");
    $("livePanel").classList.remove("hidden");

    $("questionResult").classList.add("hidden");
    $("leaderboard").classList.add("hidden");

    $("liveStatus").textContent = "بانتظار الطلبة";
    $("liveQuestion").textContent = "لم يبدأ الاختبار بعد.";

    $("launchBtn").disabled = false;
    $("pauseBtn").disabled = true;
    $("resumeBtn").disabled = true;
    $("nextBtn").disabled = true;
    $("endBtn").disabled = true;

    openView("live");

    socket.emit("teacher:watch", {
      code: data.code
    });

    refreshSession(data.code);

  } catch (err) {
    alert(err.message || "حدث خطأ");
  }
}

// ==================================
// REFRESH SESSION
// ==================================

async function refreshSession(code) {
  const response = await fetch(`/api/sessions/${code}`);

  if (response.ok) {
    renderSession(await response.json());
  }
}

// ==================================
// RENDER SESSION
// ==================================

function renderSession(state) {
  $("studentCount").textContent = state.students.length;

  $("studentList").innerHTML =
    state.students.map(s =>
      `<span class="student-chip">${escapeAttr(s.avatar)} ${escapeAttr(s.name)}</span>`
    ).join("") || "لا يوجد طلبة بعد.";

  if (state.status === "waiting") {
    $("liveStatus").textContent = "بانتظار الطلبة";
  }

  if (state.status === "running") {
    $("liveStatus").textContent = "الاختبار جارٍ";
  }

  if (state.status === "paused") {
    $("liveStatus").textContent = "الاختبار متوقف مؤقتاً";
  }

  if (state.status === "finished") {
    $("liveStatus").textContent = "انتهى الاختبار";
  }

  $("launchBtn").disabled = state.status !== "waiting";
  $("pauseBtn").disabled = state.status !== "running";
  $("resumeBtn").disabled = state.status !== "paused";

  $("nextBtn").disabled =
    !["running", "paused"].includes(state.status);

  $("endBtn").disabled = state.status === "finished";
}

// ==================================
// SOCKET EVENTS
// ==================================

socket.on("session:state", state => {
  if (state.code === activeCode) {
    renderSession(state);
  }
});

socket.on("question:started", data => {
  if (!activeCode) return;

  $("liveQuestion").textContent =
    `السؤال ${data.index + 1} من ${data.total}: ${data.question.text}`;

  $("questionResult").classList.add("hidden");
});

socket.on("question:result", data => {
  $("questionResult").classList.remove("hidden");

  $("questionResult").innerHTML =
    `<h3>نتائج السؤال</h3>
     <p>الإجابة الصحيحة:
       ${escapeAttr(data.counts[data.correctIndex]?.option || "")}
     </p>` +
    data.counts.map((x, i) => `
      <div class="result-row">
        <span>${escapeAttr(x.option)} ${i === data.correctIndex ? "✓" : ""}</span>
        <b>${x.percentage}% (${x.count})</b>
      </div>
    `).join("");
});

socket.on("session:finished", board => {
  $("liveStatus").textContent = "انتهى الاختبار";

  $("leaderboard").classList.remove("hidden");

  $("leaderboard").innerHTML =
    "<h3>الترتيب النهائي</h3>" +
    board.map((x, i) => `
      <div class="result-row">
        <span>${i + 1}. ${escapeAttr(x.avatar)} ${escapeAttr(x.name)}</span>
        <b>${x.correct}/${x.total} (${x.percentage}%)</b>
      </div>
    `).join("");
});

// ==================================
// TEACHER ACTIONS
// ==================================

function teacherAction(event) {
  if (!activeCode) return;

  socket.emit(event, { code: activeCode }, result => {
    if (!result?.ok) {
      alert(result?.error || "تعذر تنفيذ العملية");
    }
  });
}

$("launchBtn").addEventListener("click", () => {
  teacherAction("teacher:launch");
});

$("pauseBtn").addEventListener("click", () => {
  teacherAction("teacher:pause");
});

$("resumeBtn").addEventListener("click", () => {
  teacherAction("teacher:resume");
});

$("nextBtn").addEventListener("click", () => {
  teacherAction("teacher:next");
});

$("endBtn").addEventListener("click", () => {
  if (confirm("هل تريد إنهاء الاختبار؟")) {
    teacherAction("teacher:end");
  }
});

// ==================================
// INITIALIZATION
// ==================================

addQuestion();
loadQuizzes();
