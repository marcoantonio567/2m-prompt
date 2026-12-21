// Auxiliar nativo do assistente. O app compila este arquivo com o csc.exe que já vem no Windows.
//   helper.exe desktop   captura a tela e envia mouse/teclado (um pedido JSON por linha)
//   helper.exe mic       repassa o som do microfone (PCM 16 kHz mono) para o reconhecimento local
//   helper.exe speech    ouve o microfone e devolve o texto em pt-BR (reconhecimento online do Windows; só reserva)
// Fechar a entrada padrão encerra o processo (e, nos modos mic e speech, desliga o microfone).
// Atenção: o csc.exe do Windows só entende C# 5.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Media.SpeechRecognition;
using Point = System.Drawing.Point;
using Dict = System.Collections.Generic.Dictionary<string, object>;

static class Program {
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
  static StreamWriter output;
  public static void Send(Dict d) { lock (output) { output.Write(Json.Serialize(d) + "\n"); output.Flush(); } }

  static int Main(string[] args) {
    output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    if (args.Length > 0 && args[0] == "mic") return Speech.Raw(input);
    if (args.Length > 0 && args[0] == "speech") return Speech.Run(input, args.Length > 1 ? args[1] : null);
    // coordenadas em pixels reais, mesmo com a escala do Windows em 125%/150%
    try { Native.SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch { Native.SetProcessDPIAware(); }
    string line;
    while ((line = input.ReadLine()) != null) {
      if (line.Trim() == "") continue;
      object id = null;
      try {
        var m = Json.Deserialize<Dict>(line);
        m.TryGetValue("id", out id);
        var r = Desktop.Handle(m);
        r["id"] = id; r["ok"] = true; Send(r);
      } catch (Exception e) { Send(new Dict { { "id", id }, { "ok", false }, { "error", e.Message } }); }
    }
    return 0;
  }
}

static class Speech {
  static SpeechRecognizer rec;
  static volatile bool closing;

  static void Fail(Exception e) {
    if (e is AggregateException) e = ((AggregateException)e).Flatten().InnerException;
    string code = "outro";
    if ((uint)e.HResult == 0x80045509) code = "privacidade";       // reconhecimento de fala online desligado
    else if (e is UnauthorizedAccessException) code = "microfone"; // acesso ao microfone negado
    Program.Send(new Dict { { "ev", "error" }, { "code", code }, { "message", e.Message } });
  }

  // espera uma operação do WinRT (o AsTask() não compila com o csc.exe do Windows)
  static void Done(IAsyncInfo op) {
    while (op.Status == AsyncStatus.Started) Thread.Sleep(10);
    if (op.Status == AsyncStatus.Error) throw op.ErrorCode;
    if (op.Status == AsyncStatus.Canceled) throw new OperationCanceledException();
  }

  static int failures;
  static int silence = 3600; // segundos; o padrão do Windows (5 s) desligava a escuta no meio do uso

  static void Emit(string ev, string key, object value) { Program.Send(new Dict { { "ev", ev }, { key, value } }); }

  static void Listen() {
    var r = rec = new SpeechRecognizer(new Language("pt-BR"));
    var limit = TimeSpan.FromSeconds(silence);
    r.Timeouts.InitialSilenceTimeout = limit;
    r.Timeouts.BabbleTimeout = TimeSpan.Zero;
    r.ContinuousRecognitionSession.AutoStopSilenceTimeout = limit;
    r.Constraints.Add(new SpeechRecognitionTopicConstraint(SpeechRecognitionScenario.Dictation, "ditado"));
    var op = r.CompileConstraintsAsync(); Done(op);
    var c = op.GetResults();
    if (c.Status != SpeechRecognitionResultStatus.Success) throw new Exception("O Windows não preparou o ditado: " + c.Status);
    r.StateChanged += (s, a) => Emit("state", "state", a.State.ToString());
    r.RecognitionQualityDegrading += (s, a) => Emit("problem", "problem", a.Problem.ToString());
    r.HypothesisGenerated += (s, a) => Emit("partial", "text", a.Hypothesis.Text);
    var session = r.ContinuousRecognitionSession;
    session.ResultGenerated += (s, a) => {
      failures = 0;
      bool rejected = a.Result.Confidence == SpeechRecognitionConfidence.Rejected || a.Result.Text.Trim() == "";
      if (rejected) Emit("rejected", "text", a.Result.Text);
      else Program.Send(new Dict { { "ev", "final" }, { "text", a.Result.Text }, { "confidence", a.Result.Confidence.ToString() } });
    };
    session.Completed += (s, a) => { if (!closing) Task.Run(() => Again(session, a.Status)); };
    Done(session.StartAsync());
    Emit("listening", "silence", silence);
  }

  // A escuta parou sem ninguém pedir: volta a ouvir. Só desiste depois de várias falhas seguidas.
  static void Again(SpeechContinuousRecognitionSession session, SpeechRecognitionResultStatus status) {
    bool normal = status == SpeechRecognitionResultStatus.TimeoutExceeded || status == SpeechRecognitionResultStatus.Success;
    Emit("restart", "status", status.ToString());
    try {
      if (normal) { Thread.Sleep(100); Done(session.StartAsync()); Emit("listening", "silence", silence); return; }
    } catch { }
    while (!closing) {
      if (++failures > 5) { Fail(new Exception("a escuta parou várias vezes seguidas (" + status + ").")); Environment.Exit(1); }
      Thread.Sleep(500 * failures);
      try { try { rec.Dispose(); } catch { } Listen(); return; }
      catch (Exception e) { if (failures >= 5) { Fail(e); Environment.Exit(1); } }
    }
  }

  // Lê o microfone padrão em PCM 16 kHz mono de 16 bits até fechar. Devolve o erro do Windows, ou -1 se o som parar de chegar.
  static int Capture(int ms, Action<byte[]> sink) {
    var f = new Native.WAVEFORMATEX { tag = 1, channels = 1, rate = 16000, bytesPerSec = 32000, align = 2, bits = 16 };
    IntPtr h;
    int err = Native.waveInOpen(out h, -1, ref f, IntPtr.Zero, IntPtr.Zero, 0);
    if (err != 0) return err;
    int bytes = 32 * ms, size = Marshal.SizeOf(typeof(Native.WAVEHDR));
    var heads = new IntPtr[8];
    for (int i = 0; i < heads.Length; i++) {
      heads[i] = Marshal.AllocHGlobal(size);
      Marshal.StructureToPtr(new Native.WAVEHDR { data = Marshal.AllocHGlobal(bytes), length = (uint)bytes }, heads[i], false);
      Native.waveInPrepareHeader(h, heads[i], size); Native.waveInAddBuffer(h, heads[i], size);
    }
    Native.waveInStart(h);
    var buf = new byte[bytes];
    for (int i = 0; !closing; i = (i + 1) % heads.Length) {
      Native.WAVEHDR w;
      int waited = 0;
      do {
        Thread.Sleep(10);
        if ((waited += 10) > 4000) return -1;
        w = (Native.WAVEHDR)Marshal.PtrToStructure(heads[i], typeof(Native.WAVEHDR));
      } while ((w.flags & 1) == 0 && !closing);
      if (closing) break;
      Marshal.Copy(w.data, buf, 0, bytes);
      Native.waveInAddBuffer(h, heads[i], size);
      sink(buf);
    }
    return 0;
  }

  // Nível do microfone (0 a 100), para o usuário ver se o som está chegando.
  static void Meter() {
    int last = -1, zeros = 0;
    Capture(150, buf => {
      double sum = 0; int peak = 0, n = buf.Length / 2;
      for (int i = 0; i < n; i++) { int x = BitConverter.ToInt16(buf, i * 2); sum += (double)x * x; peak = Math.Max(peak, Math.Abs(x)); }
      // -65 dB = 0, -20 dB = 100
      double db = 20 * Math.Log10(Math.Max(1, Math.Sqrt(sum / n)) / 32768);
      int v = (int)Math.Max(0, Math.Min(100, (db + 65) / 45 * 100));
      if (v != last) { last = v; Emit("level", "v", v); }
      zeros = peak == 0 ? zeros + 1 : 0;
      if (zeros == 27) Emit("problem", "problem", "Mute"); // 4 s de silêncio digital: mudo ou sem sinal
    });
  }

  // Modo mic: só repassa o som, para o reconhecimento local (speech-local.js).
  public static int Raw(StreamReader input) {
    var o = Console.OpenStandardOutput();
    Task.Run(() => { while (input.ReadLine() != null) { } closing = true; });
    int err;
    try { err = Capture(60, buf => { o.Write(buf, 0, buf.Length); o.Flush(); }); } catch (IOException) { return 0; } // quem ouvia saiu
    if (err != 0) Console.Error.Write("erro:" + err);
    return err == 0 ? 0 : 1;
  }

  public static int Run(StreamReader input, string limit) {
    if (limit != null) silence = int.Parse(limit); // usado nos testes
    try { Listen(); } catch (Exception e) { Fail(e); return 1; }
    Task.Run(() => { try { Meter(); } catch { } });
    while (input.ReadLine() != null) { }
    closing = true;
    return 0;
  }
}

static class Desktop {
  static Point? last;           // onde o assistente deixou o mouse: se mudou, o usuário está usando
  const int UserMovedPx = 12;

  static int I(Dict m, string k, int def = 0) { object v; return m.TryGetValue(k, out v) && v != null ? Convert.ToInt32(v) : def; }
  static long L(Dict m, string k) { object v; return m.TryGetValue(k, out v) && v != null ? Convert.ToInt64(v) : 0; }
  static string S(Dict m, string k) { object v; return m.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }

  // O usuário mexeu no mouse desde a última ação? Isso não para nada: só faz o mouse voltar para onde ele estava.
  static bool UserMoved(Point p) {
    return last != null && (Math.Abs(p.X - last.Value.X) > UserMovedPx || Math.Abs(p.Y - last.Value.Y) > UserMovedPx);
  }
  static bool ButtonHeld() { return Native.GetAsyncKeyState(1) < 0 || Native.GetAsyncKeyState(2) < 0 || Native.GetAsyncKeyState(4) < 0; }
  static Dict Flag(string k) { return new Dict { { k, true } }; }
  static void Place(int x, int y, bool hold = false) {
    if (hold) Native.Hold(x, y);
    Native.SetCursorPos(x, y);
    Point p; Native.GetCursorPos(out p); last = p;
    Thread.Sleep(40);
  }

  public static Dict Handle(Dict m) {
    string op = S(m, "op");
    long avoid = L(m, "avoid"); // a janela do próprio assistente: ele nunca pode clicar ou digitar nela
    int x = I(m, "x"), y = I(m, "y");
    switch (op) {
      case "shot": return Shot(I(m, "screen"), I(m, "maxW", 1366));
      case "probe": return Probe(() => AutomationElement.FromPoint(new System.Windows.Point(x, y)), Root(Native.WindowFromPoint(new Point(x, y))));
      case "probeFocus": return Probe(() => AutomationElement.FocusedElement, Native.GetForegroundWindow());
      case "windows": return Windows(avoid);
      case "activate": return new Dict { { "active", Activate((IntPtr)L(m, "hwnd")) } };
      case "move": case "click": case "scroll": case "drag":
        if (ButtonHeld()) return Flag("busy");
        if ((long)Root(Native.WindowFromPoint(new Point(x, y))) == avoid) return Flag("overlay");
        if (op == "drag" && (long)Root(Native.WindowFromPoint(new Point(I(m, "x2"), I(m, "y2")))) == avoid) return Flag("overlay");
        Point user; Native.GetCursorPos(out user);
        bool giveBack = op != "move" && UserMoved(user);
        // Durante a ação (décimos de segundo) o mouse fica preso no ponto: um movimento do usuário não desvia o clique.
        try {
          Place(x, y, op != "move");
          if (op == "click") Click(x, y, S(m, "button"), Math.Max(1, Math.Min(3, I(m, "count", 1))));
          if (op == "scroll") {
            if (I(m, "dy") != 0) Native.MouseAt(x, y, 0x0800, -120 * I(m, "dy"));
            if (I(m, "dx") != 0) Native.MouseAt(x, y, 0x1000, 120 * I(m, "dx"));
          }
          if (op == "drag") {
            int x2 = I(m, "x2"), y2 = I(m, "y2");
            Native.MouseAt(x, y, 0x0002, 0);
            try { for (int i = 1; i <= 15; i++) { Place(x + (x2 - x) * i / 15, y + (y2 - y) * i / 15, true); } }
            finally { Native.MouseAt(x2, y2, 0x0004, 0); }
          }
          if (giveBack) Thread.Sleep(40);
        } finally { Native.Release(); }
        if (giveBack) Place(user.X, user.Y);
        return new Dict();
      case "text": case "keys":
        long fg = (long)Native.GetForegroundWindow();
        if (fg == avoid) return Flag("overlay");
        if (L(m, "hwnd") != 0 && fg != L(m, "hwnd")) return Flag("changed");
        if (op == "text") foreach (char c in S(m, "text")) { Native.Char(c); Thread.Sleep(4); }
        else Keys(S(m, "keys"));
        return new Dict();
    }
    throw new Exception("operação desconhecida: " + op);
  }

  static void Click(int x, int y, string button, int count) {
    uint down = 0x0002, up = 0x0004;
    if (button == "direito") { down = 0x0008; up = 0x0010; }
    if (button == "meio") { down = 0x0020; up = 0x0040; }
    for (int i = 0; i < count; i++) { Native.MouseAt(x, y, down, 0); Thread.Sleep(30); Native.MouseAt(x, y, up, 0); Thread.Sleep(50); }
  }

  static readonly Dictionary<string, ushort> Vk = new Dictionary<string, ushort> {
    {"ctrl",0x11},{"alt",0x12},{"shift",0x10},{"win",0x5B},{"enter",0x0D},{"tab",0x09},{"esc",0x1B},{"space",0x20},
    {"backspace",0x08},{"delete",0x2E},{"insert",0x2D},{"home",0x24},{"end",0x23},{"pageup",0x21},{"pagedown",0x22},
    {"up",0x26},{"down",0x28},{"left",0x25},{"right",0x27},{"printscreen",0x2C},{"apps",0x5D}
  };
  static void Keys(string combo) {
    var codes = new List<ushort>();
    foreach (var raw in combo.Split('+')) {
      string k = raw.Trim().ToLowerInvariant(); ushort v; int f;
      if (Vk.TryGetValue(k, out v)) codes.Add(v);
      else if (k.Length > 1 && k[0] == 'f' && int.TryParse(k.Substring(1), out f) && f >= 1 && f <= 24) codes.Add((ushort)(0x6F + f));
      else if (k.Length == 1) {
        short s = Native.VkKeyScan(k[0]);
        if (s == -1) throw new Exception("Tecla desconhecida: " + k);
        codes.Add((ushort)(s & 0xff));
      } else throw new Exception("Tecla desconhecida: " + k);
    }
    int n = 0;
    try { foreach (var c in codes) { Native.Key(c, false); n++; Thread.Sleep(15); } }
    finally { for (int i = n - 1; i >= 0; i--) Native.Key(codes[i], true); }
  }

  static Dict Shot(int index, int maxW) {
    var all = System.Windows.Forms.Screen.AllScreens;
    if (index < 0 || index >= all.Length) throw new Exception("Monitor inexistente. Há " + all.Length + ".");
    var b = all[index].Bounds;
    int w = Math.Min(maxW, b.Width), h = (int)Math.Round((double)b.Height * w / b.Width);
    using (var full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb))
    using (var small = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
      using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(full, 0, 0, w, h); }
      using (var ms = new MemoryStream()) {
        var p = new EncoderParameters(1); p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 80L);
        foreach (var codec in ImageCodecInfo.GetImageEncoders()) if (codec.MimeType == "image/jpeg") small.Save(ms, codec, p);
        Point cur; Native.GetCursorPos(out cur);
        IntPtr fg = Native.GetForegroundWindow();
        return new Dict { { "jpg", Convert.ToBase64String(ms.ToArray()) }, { "w", w }, { "h", h }, { "x", b.X }, { "y", b.Y },
          { "sw", b.Width }, { "sh", b.Height }, { "screens", all.Length }, { "title", Title(fg) }, { "process", Proc(fg) },
          { "cx", cur.X }, { "cy", cur.Y } };
      }
    }
  }

  static IntPtr Root(IntPtr h) { return Native.GetAncestor(h, 2); }
  static string Title(IntPtr h) { var sb = new StringBuilder(400); Native.GetWindowText(h, sb, 400); return sb.ToString(); }
  static string Proc(IntPtr h) {
    uint pid; Native.GetWindowThreadProcessId(h, out pid);
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }

  // O que há no ponto (ou com o foco): é o que decide se a ação precisa de confirmação.
  static Dict Probe(Func<AutomationElement> find, IntPtr hwnd) {
    var r = new Dict { { "hwnd", (long)hwnd }, { "title", Title(hwnd) }, { "process", Proc(hwnd) }, { "known", false },
      { "name", "" }, { "type", "" }, { "help", "" }, { "password", false } };
    var t = Task.Run(() => {
      var el = find();
      if (el == null) return null;
      var d = new Dict();
      var pick = el;
      // o clique pode cair no texto/ícone de dentro do botão: sobe até o controle clicável
      for (int i = 0; i < 4 && el != null; i++) {
        var ct = el.Current.ControlType;
        if (ct == ControlType.Button || ct == ControlType.Hyperlink || ct == ControlType.MenuItem || ct == ControlType.SplitButton
          || ct == ControlType.ListItem || ct == ControlType.TabItem || ct == ControlType.CheckBox || ct == ControlType.Edit) { pick = el; break; }
        el = TreeWalker.ControlViewWalker.GetParent(el);
      }
      var c = pick.Current;
      d["name"] = c.Name ?? ""; d["type"] = c.ControlType.ProgrammaticName.Replace("ControlType.", "");
      d["help"] = ((c.HelpText ?? "") + " " + (c.AutomationId ?? "")).Trim(); d["password"] = c.IsPassword; d["known"] = true;
      return d;
    });
    try { if (t.Wait(1500) && t.Result != null) foreach (var kv in t.Result) r[kv.Key] = kv.Value; } catch { }
    return r;
  }

  static Dict Windows(long avoid) {
    var list = new List<Dict>();
    Native.EnumWindows((h, l) => {
      string t = Title(h); int cloaked = 0;
      Native.DwmGetWindowAttribute(h, 14, out cloaked, 4);
      if (Native.IsWindowVisible(h) && t != "" && cloaked == 0 && (long)h != avoid)
        list.Add(new Dict { { "hwnd", (long)h }, { "title", t }, { "process", Proc(h) }, { "minimized", Native.IsIconic(h) } });
      return true;
    }, IntPtr.Zero);
    return new Dict { { "windows", list } };
  }

  static bool Activate(IntPtr h) {
    if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
    uint pid, target = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out pid), me = Native.GetCurrentThreadId();
    bool joined = target != me && Native.AttachThreadInput(me, target, true);
    try { Native.BringWindowToTop(h); Native.SetForegroundWindow(h); } finally { if (joined) Native.AttachThreadInput(me, target, false); }
    Thread.Sleep(120);
    return Native.GetForegroundWindow() == h;
  }
}

static class Native {
  [StructLayout(LayoutKind.Sequential)] public struct WAVEFORMATEX { public ushort tag, channels; public uint rate, bytesPerSec; public ushort align, bits, extra; }
  [StructLayout(LayoutKind.Sequential)] public struct WAVEHDR { public IntPtr data; public uint length, recorded; public IntPtr user; public uint flags, loops; public IntPtr next, reserved; }
  [DllImport("winmm.dll")] public static extern int waveInOpen(out IntPtr h, int device, ref WAVEFORMATEX f, IntPtr cb, IntPtr inst, int flags);
  [DllImport("winmm.dll")] public static extern int waveInPrepareHeader(IntPtr h, IntPtr head, int size);
  [DllImport("winmm.dll")] public static extern int waveInAddBuffer(IntPtr h, IntPtr head, int size);
  [DllImport("winmm.dll")] public static extern int waveInStart(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
  [DllImport("user32.dll")] static extern bool ClipCursor(ref RECT r);
  [DllImport("user32.dll")] static extern bool ClipCursor(IntPtr none);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char c);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint c, uint t);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] i, int size);

  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public int data; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  static void Push(params INPUT[] a) {
    if (SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))) != a.Length)
      throw new Exception("O Windows bloqueou a entrada (janela de administrador ou tela protegida?).");
  }
  static INPUT M(int dx, int dy, uint flags, int data) { var i = new INPUT { type = 0 }; i.u.mi = new MOUSEINPUT { dx = dx, dy = dy, flags = flags, data = data }; return i; }
  public static void Hold(int x, int y) { var r = new RECT { left = x, top = y, right = x + 1, bottom = y + 1 }; ClipCursor(ref r); }
  public static void Release() { ClipCursor(IntPtr.Zero); }
  // Posição e botão no mesmo evento. O Windows solta o mouse quando a janela em foco muda (o próprio clique faz isso): prende de novo.
  public static void MouseAt(int x, int y, uint flags, int data) {
    Hold(x, y);
    int left = GetSystemMetrics(76), top = GetSystemMetrics(77), w = GetSystemMetrics(78), h = GetSystemMetrics(79); // todos os monitores
    int ax = (int)(((long)(x - left) * 65536 + w - 1) / w), ay = (int)(((long)(y - top) * 65536 + h - 1) / h);
    Push(M(ax, ay, 0x0001 | 0x4000 | 0x8000 | flags, data));
  }
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT { type = 1 }; i.u.ki = new KEYBDINPUT { vk = vk, scan = scan, flags = flags }; return i; }
  public static void Key(ushort vk, bool up) {
    bool ext = (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5D || vk == 0x2C;
    Push(K(vk, (ushort)MapVirtualKey(vk, 0), (up ? 2u : 0u) | (ext ? 1u : 0u)));
  }
  public static void Char(char c) {
    if (c == '\r') return;
    if (c == '\n') { Key(0x0D, false); Key(0x0D, true); return; }
    if (c == '\t') { Key(0x09, false); Key(0x09, true); return; }
    Push(K(0, c, 4), K(0, c, 6));
  }
}
