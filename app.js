// webmeet 基本骨架：大廳 + 本機攝影機／麥克風預覽
// 尚未包含多人連線（需要信令伺服器與 WebRTC）

const $ = (id) => document.getElementById(id);

let localStream = null;

// 產生會議室代碼，例如 abc-1234
function makeRoomCode() {
  const letters = "abcdefghjkmnpqrstuvwxyz";
  let code = "";
  for (let i = 0; i < 3; i++) code += letters[Math.floor(Math.random() * letters.length)];
  return code + "-" + Math.floor(1000 + Math.random() * 9000);
}

// 網址帶 ?room=xxx 時自動填入
const params = new URLSearchParams(location.search);
if (params.get("room")) $("room").value = params.get("room");

$("newRoom").addEventListener("click", () => {
  $("room").value = makeRoomCode();
});

$("join").addEventListener("click", async () => {
  const name = $("name").value.trim();
  const room = $("room").value.trim();
  $("lobbyMsg").textContent = "";

  if (!name) return ($("lobbyMsg").textContent = "請輸入你的名稱");
  if (!room) return ($("lobbyMsg").textContent = "請輸入或產生會議室代碼");

  try {
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  } catch (err) {
    $("lobbyMsg").textContent =
      "無法開啟攝影機或麥克風：" + err.message + "（需在 HTTPS 或 localhost 下使用，並允許權限）";
    return;
  }

  $("localVideo").srcObject = localStream;
  $("roomLabel").textContent = room;
  $("userLabel").textContent = name;
  history.replaceState(null, "", "?room=" + encodeURIComponent(room));

  $("lobby").classList.add("hidden");
  $("meeting").classList.remove("hidden");
});

function toggleTrack(kind, button, onText, offText) {
  if (!localStream) return;
  const tracks = kind === "audio" ? localStream.getAudioTracks() : localStream.getVideoTracks();
  tracks.forEach((t) => (t.enabled = !t.enabled));
  const enabled = tracks.length > 0 && tracks[0].enabled;
  button.textContent = enabled ? offText : onText;
  button.classList.toggle("off", !enabled);
}

$("toggleMic").addEventListener("click", (e) =>
  toggleTrack("audio", e.currentTarget, "開啟麥克風", "關閉麥克風")
);
$("toggleCam").addEventListener("click", (e) =>
  toggleTrack("video", e.currentTarget, "開啟攝影機", "關閉攝影機")
);

$("copyRoom").addEventListener("click", async () => {
  const link = location.origin + location.pathname + "?room=" + encodeURIComponent($("roomLabel").textContent);
  try {
    await navigator.clipboard.writeText(link);
    $("meetingMsg").style.color = "#2f8132";
    $("meetingMsg").textContent = "已複製會議連結";
  } catch {
    $("meetingMsg").textContent = "複製失敗，請手動複製網址";
  }
});

$("leave").addEventListener("click", () => {
  if (localStream) localStream.getTracks().forEach((t) => t.stop());
  localStream = null;
  $("localVideo").srcObject = null;
  $("meeting").classList.add("hidden");
  $("lobby").classList.remove("hidden");
  $("meetingMsg").textContent = "";
  history.replaceState(null, "", location.pathname);
});
