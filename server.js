const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const QRCode = require("qrcode");
const initSqlJs = require("sql.js");
const { Server } = require("socket.io");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, "livequiz.sqlite");
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

let db;
const sessions = new Map();

function persistDb() {
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}
function run(sql, params = []) {
  db.run(sql, params);
  persistDb();
}
function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}
function one(sql, params = []) {
  return all(sql, params)[0] || null;
}
function makeCode() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}
function publicQuestion(q) {
  return { id: q.id, text: q.text, options: q.options, duration: q.duration };
}
function sessionSnapshot(s) {
  return {
    code: s.code,
    status: s.status,
    currentIndex: s.currentIndex,
    questionCount: s.questions.length,
    remainingMs: s.status === "running" ? Math.max(0, s.endsAt - Date.now()) : s.remainingMs,
    question: s.currentIndex >= 0 && s.currentIndex < s.questions.length
      ? publicQuestion(s.questions[s.currentIndex]) : null,
    students: [...s.students.values()].map(x => ({ id: x.id, name: x.name, avatar: x.avatar }))
  };
}
function broadcastState(s) {
  io.to(s.code).emit("session:state", sessionSnapshot(s));
}
function questionStats(s, qIndex) {
  const q = s.questions[qIndex];
  const answers = [...s.answers.values()].filter(a => a.questionIndex === qIndex);
  const counts = q.options.map((option, index) => ({
    option,
    count: answers.filter(a => a.optionIndex === index).length
  }));
  const total = answers.length;
  return {
    questionId: q.id,
    correctIndex: q.correctIndex,
    total,
    counts: counts.map(x => ({
      ...x,
      percentage: total ? Math.round((x.count / total) * 100) : 0
    }))
  };
}
function closeQuestion(s) {
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  if (s.currentIndex >= 0 && s.currentIndex < s.questions.length) {
    const stats = questionStats(s, s.currentIndex);
    io.to(s.code).emit("question:result", stats);
  }
}
function startQuestion(s, index) {
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  s.currentIndex = index;
  if (index >= s.questions.length) {
    s.status = "finished";
    s.remainingMs = 0;
    broadcastState(s);
    io.to(s.code).emit("session:finished", buildLeaderboard(s));
    return;
  }
  const q = s.questions[index];
  s.status = "running";
  s.remainingMs = q.duration * 1000;
  s.endsAt = Date.now() + s.remainingMs;
  broadcastState(s);
  io.to(s.code).emit("question:started", {
    question: publicQuestion(q),
    index,
    total: s.questions.length,
    endsAt: s.endsAt
  });
  s.timer = setTimeout(() => {
    if (s.status === "running" && s.currentIndex === index) {
      closeQuestion(s);
      startQuestion(s, index + 1);
    }
  }, s.remainingMs);
}
function buildLeaderboard(s) {
  return [...s.students.values()].map(student => {
    const answers = [...s.answers.values()].filter(a => a.studentId === student.id);
    const correct = answers.filter(a => a.correct).length;
    return {
      id: student.id,
      name: student.name,
      avatar: student.avatar,
      correct,
      answered: answers.length,
      total: s.questions.length,
      percentage: s.questions.length ? Math.round(correct / s.questions.length * 100) : 0
    };
  }).sort((a, b) => b.correct - a.correct || b.percentage - a.percentage || a.name.localeCompare(b.name));
}

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/api/quizzes", (_req, res) => {
  const quizzes = all("SELECT id,title,description,created_at FROM quizzes ORDER BY id DESC");
  res.json(quizzes);
});
app.get("/api/quizzes/:id", (req, res) => {
  const quiz = one("SELECT id,title,description FROM quizzes WHERE id=?", [Number(req.params.id)]);
  if (!quiz) return res.status(404).json({ error: "الاختبار غير موجود" });
  quiz.questions = all(
    "SELECT id,text,options_json,correct_index,duration FROM questions WHERE quiz_id=? ORDER BY position",
    [quiz.id]
  ).map(q => ({
    id: q.id, text: q.text, options: JSON.parse(q.options_json),
    correctIndex: q.correct_index, duration: q.duration
  }));
  res.json(quiz);
});
app.post("/api/quizzes", (req, res) => {
  const { title, description = "", questions } = req.body || {};
  if (!title || !Array.isArray(questions) || questions.length === 0)
    return res.status(400).json({ error: "أدخل عنوان الاختبار وسؤالاً واحداً على الأقل" });
  for (const q of questions) {
    if (!q.text || !Array.isArray(q.options) || q.options.length < 2 ||
        q.options.some(x => !String(x).trim()) ||
        !Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= q.options.length ||
        !Number.isInteger(Number(q.duration)) || Number(q.duration) < 5) {
      return res.status(400).json({ error: "تحقق من نصوص الأسئلة والاختيارات والإجابة الصحيحة والمدة" });
    }
  }
  db.run("BEGIN TRANSACTION");
  try {
    db.run("INSERT INTO quizzes(title,description,created_at) VALUES(?,?,?)",
      [String(title).trim(), String(description), new Date().toISOString()]);
    const quizId = one("SELECT last_insert_rowid() AS id").id;
    questions.forEach((q, i) => {
      db.run(
        "INSERT INTO questions(quiz_id,position,text,options_json,correct_index,duration) VALUES(?,?,?,?,?,?)",
        [quizId, i, String(q.text).trim(), JSON.stringify(q.options.map(String)), q.correctIndex, Number(q.duration)]
      );
    });
    db.run("COMMIT");
    persistDb();
    res.json({ id: quizId, message: "تم حفظ الاختبار" });
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
});
app.delete("/api/quizzes/:id", (req, res) => {
  const id = Number(req.params.id);
  db.run("DELETE FROM questions WHERE quiz_id=?", [id]);
  db.run("DELETE FROM quizzes WHERE id=?", [id]);
  persistDb();
  res.json({ ok: true });
});
app.post("/api/sessions", (req, res) => {
  const quizId = Number(req.body.quizId);
  const quiz = one("SELECT id,title,description FROM quizzes WHERE id=?", [quizId]);
  if (!quiz) return res.status(404).json({ error: "الاختبار غير موجود" });
  const questions = all(
    "SELECT id,text,options_json,correct_index,duration FROM questions WHERE quiz_id=? ORDER BY position",
    [quizId]
  ).map(q => ({
    id: q.id, text: q.text, options: JSON.parse(q.options_json),
    correctIndex: q.correct_index, duration: q.duration
  }));
  if (!questions.length) return res.status(400).json({ error: "الاختبار لا يحتوي على أسئلة" });
  let code;
  do { code = makeCode(); } while (sessions.has(code));
  sessions.set(code, {
    code, quizId, title: quiz.title, questions, status: "waiting",
    currentIndex: -1, remainingMs: 0, endsAt: 0, timer: null,
    students: new Map(), answers: new Map()
  });
  res.json({
    code,
    joinUrl: `${req.protocol}://${req.get("host")}/student.html?code=${code}`
  });
});
app.get("/api/sessions/:code", (req, res) => {
  const s = sessions.get(req.params.code.toUpperCase());
  if (!s) return res.status(404).json({ error: "الجلسة غير موجودة" });
  res.json({ ...sessionSnapshot(s), title: s.title });
});
app.get("/api/sessions/:code/qr", async (req, res) => {
  const s = sessions.get(req.params.code.toUpperCase());
  if (!s) return res.status(404).send("Session not found");
  const url = `${req.protocol}://${req.get("host")}/student.html?code=${s.code}`;
  try {
    const png = await QRCode.toBuffer(url, { width: 320, margin: 2 });
    res.type("png").send(png);
  } catch {
    res.status(500).send("QR generation failed");
  }
});

io.on("connection", socket => {
  socket.on("teacher:watch", ({ code }) => {
    const sessionCode = String(code || "").toUpperCase();
    const s = sessions.get(sessionCode);
    if (!s) return;
    socket.join(sessionCode);
    socket.emit("session:state", sessionSnapshot(s));
  });
  socket.on("session:join", ({ code, name, avatar }, callback = () => {}) => {
    code = String(code || "").toUpperCase();
    const s = sessions.get(code);
    if (!s) return callback({ ok: false, error: "رمز الاختبار غير صحيح أو انتهت الجلسة" });
    if (s.status === "finished") return callback({ ok: false, error: "انتهى الاختبار" });
    if (s.status !== "waiting") return callback({ ok: false, error: "بدأ الاختبار بالفعل، لا يمكن الانضمام الآن" });
    const cleanName = String(name || "").trim().slice(0, 30);
    if (!cleanName) return callback({ ok: false, error: "أدخل اسمك" });
    const studentId = crypto.randomUUID();
    const student = { id: studentId, name: cleanName, avatar: String(avatar || "🌙") };
    s.students.set(studentId, student);
    socket.join(code);
    socket.data.code = code;
    socket.data.studentId = studentId;
    socket.emit("student:joined", { student, title: s.title });
    broadcastState(s);
    callback({ ok: true, studentId, title: s.title });
  });

  socket.on("teacher:launch", ({ code }, callback = () => {}) => {
    const s = sessions.get(String(code || "").toUpperCase());
    if (!s) return callback({ ok: false, error: "الجلسة غير موجودة" });
    if (s.status !== "waiting") return callback({ ok: false, error: "تم إطلاق الاختبار أو انتهاؤه" });
    startQuestion(s, 0);
    callback({ ok: true });
  });

  socket.on("teacher:pause", ({ code }, callback = () => {}) => {
    const s = sessions.get(String(code || "").toUpperCase());
    if (!s || s.status !== "running") return callback({ ok: false, error: "لا يوجد سؤال جارٍ" });
    s.remainingMs = Math.max(0, s.endsAt - Date.now());
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.status = "paused";
    broadcastState(s);
    callback({ ok: true });
  });

  socket.on("teacher:resume", ({ code }, callback = () => {}) => {
    const s = sessions.get(String(code || "").toUpperCase());
    if (!s || s.status !== "paused") return callback({ ok: false, error: "الاختبار ليس متوقفاً" });
    s.status = "running";
    s.endsAt = Date.now() + s.remainingMs;
    const index = s.currentIndex;
    s.timer = setTimeout(() => {
      if (s.status === "running" && s.currentIndex === index) {
        closeQuestion(s);
        startQuestion(s, index + 1);
      }
    }, s.remainingMs);
    broadcastState(s);
    io.to(s.code).emit("question:resumed", { endsAt: s.endsAt });
    callback({ ok: true });
  });

  socket.on("teacher:next", ({ code }, callback = () => {}) => {
    const s = sessions.get(String(code || "").toUpperCase());
    if (!s || !["running", "paused"].includes(s.status))
      return callback({ ok: false, error: "لا يوجد سؤال للانتقال منه" });
    closeQuestion(s);
    startQuestion(s, s.currentIndex + 1);
    callback({ ok: true });
  });

  socket.on("teacher:end", ({ code }, callback = () => {}) => {
    const s = sessions.get(String(code || "").toUpperCase());
    if (!s || s.status === "finished") return callback({ ok: false, error: "الجلسة منتهية" });
    if (s.currentIndex >= 0 && s.status !== "waiting") closeQuestion(s);
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.status = "finished";
    broadcastState(s);
    io.to(s.code).emit("session:finished", buildLeaderboard(s));
    callback({ ok: true });
  });

  socket.on("student:answer", ({ optionIndex }, callback = () => {}) => {
    const code = socket.data.code;
    const studentId = socket.data.studentId;
    const s = sessions.get(code);
    if (!s || !studentId || s.status !== "running")
      return callback({ ok: false, error: "لا يمكن إرسال الإجابة الآن" });
    const q = s.questions[s.currentIndex];
    if (!q || !Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= q.options.length)
      return callback({ ok: false, error: "اختيار غير صالح" });
    const key = `${studentId}:${q.id}`;
    if (s.answers.has(key)) return callback({ ok: false, error: "لقد أجبت عن هذا السؤال" });
    const correct = optionIndex === q.correctIndex;
    s.answers.set(key, {
      studentId, questionIndex: s.currentIndex, optionIndex, correct,
      answeredAt: Date.now()
    });
    socket.emit("answer:feedback", { correct, message: correct ? "إجابة صحيحة!" : "إجابة غير صحيحة." });
    callback({ ok: true });
  });
});

(async () => {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(new Uint8Array(fs.readFileSync(DB_PATH)));
  } else {
    db = new SQL.Database();
  }
  db.run(`
    CREATE TABLE IF NOT EXISTS quizzes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL,
      position INTEGER NOT NULL,
      text TEXT NOT NULL,
      options_json TEXT NOT NULL,
      correct_index INTEGER NOT NULL,
      duration INTEGER NOT NULL,
      FOREIGN KEY(quiz_id) REFERENCES quizzes(id)
    );
  `);
  persistDb();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`LiveQuiz is running at http://localhost:${PORT}`);
  });
})();
