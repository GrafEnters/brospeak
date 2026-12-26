// Маркер BroSpeak: рисует поверх игры линии, которые передаёт открытая вкладка BroSpeak.
// Сам в интернет не ходит: слушает только этот компьютер и только страницу BroSpeak.
// Собирается компилятором, который уже есть в Windows: marker/build.cmd
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("BroSpeak Marker")]
[assembly: AssemblyProduct("BroSpeak Marker")]
[assembly: AssemblyDescription("Рисунки друзей поверх игры")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Program
{
    const string Scheme = "brospeak-marker";
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\BroSpeakMarker";
    static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BroSpeakMarker");
    static readonly string Target = Path.Combine(Folder, "BroSpeakMarker.exe");

    [STAThread]
    static int Main(string[] args)
    {
        // Координаты в настоящих пикселях каждого монитора. Старая Windows 10 этой функции не знает.
        try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
        Application.EnableVisualStyles();
        try
        {
            if (args.Length == 0) return Install(false);
            if (args[0] == "--install") return Install(true);
            if (args[0] == "--uninstall") return Uninstall(args.Length > 1 && args[1] == "--quiet");
            return Run(args[0]);
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Маркер BroSpeak", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    static int Install(bool quiet)
    {
        if (!quiet && MessageBox.Show("Установить маркер BroSpeak?\n\nДрузья смогут рисовать поверх твоей игры, пока ты показываешь им экран. Запускать и останавливать маркер можно прямо на сайте.",
            "Маркер BroSpeak", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return 2;
        StopOthers();
        string self = Application.ExecutablePath;
        Directory.CreateDirectory(Folder);
        if (!string.Equals(self, Target, StringComparison.OrdinalIgnoreCase))
        {
            for (int i = 0; ; i++)
            {
                try { File.Copy(self, Target, true); break; }
                catch (IOException) { if (i > 20) throw; Thread.Sleep(150); }
            }
        }
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + Scheme))
        {
            key.SetValue("", "URL:Маркер BroSpeak");
            key.SetValue("URL Protocol", "");
            using (RegistryKey icon = key.CreateSubKey("DefaultIcon")) icon.SetValue("", "\"" + Target + "\",0");
            using (RegistryKey command = key.CreateSubKey(@"shell\open\command")) command.SetValue("", "\"" + Target + "\" \"%1\"");
        }
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", "Маркер BroSpeak");
            key.SetValue("DisplayIcon", Target);
            key.SetValue("DisplayVersion", "1.0");
            key.SetValue("Publisher", "BroSpeak");
            key.SetValue("UninstallString", "\"" + Target + "\" --uninstall");
            key.SetValue("NoModify", 1);
            key.SetValue("NoRepair", 1);
        }
        if (!quiet) MessageBox.Show("Готово! Вернись на страницу BroSpeak и нажми «Запустить».", "Маркер BroSpeak", MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    static int Uninstall(bool quiet)
    {
        if (!quiet && MessageBox.Show("Удалить маркер BroSpeak?", "Маркер BroSpeak", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return 2;
        StopOthers();
        Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\" + Scheme, false);
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
        if (File.Exists(Target))
        {
            // Работающий файл сам себя не удалит: это сделает командная строка через пару секунд.
            // Удаляем только свой файл и папку, если она опустела.
            Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 3 127.0.0.1 >nul & del /q \"" + Target + "\" & rd \"" + Folder + "\"")
                { CreateNoWindow = true, UseShellExecute = false, WorkingDirectory = Path.GetTempPath() });
        }
        if (!quiet) MessageBox.Show("Маркер удалён.", "Маркер BroSpeak", MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    static EventWaitHandle StopSignal()
    {
        return new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\BroSpeakMarkerStop");
    }

    static void StopOthers()
    {
        using (EventWaitHandle stop = StopSignal())
        {
            stop.Set();
            Thread.Sleep(400);
            stop.Reset();
        }
    }

    // brospeak-marker://start/порт/ключ. Ключ придумывает страница, без него соединение не примем.
    static int Run(string link)
    {
        string[] parts = link.Split(new[] { ':', '/' }, StringSplitOptions.RemoveEmptyEntries);
        int port;
        if (parts.Length != 4 || parts[0] != Scheme || parts[1] != "start" || !int.TryParse(parts[2], out port) || port < 1024 || port > 65535 || parts[3].Length < 16)
            throw new ArgumentException("Запусти маркер кнопкой на странице BroSpeak.");
        StopOthers();
        using (EventWaitHandle stop = StopSignal())
        using (Overlay overlay = new Overlay())
        using (Server server = new Server(port, parts[3], overlay))
        using (NotifyIcon tray = new NotifyIcon())
        {
            IntPtr handle = overlay.Handle; // окно создаётся сразу, показывается только с линиями
            RegisteredWaitHandle wait = ThreadPool.RegisterWaitForSingleObject(stop, delegate { overlay.Quit(); }, null, -1, true);
            tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            tray.Text = "Маркер BroSpeak: друзья могут рисовать поверх экрана";
            tray.ContextMenu = new ContextMenu(new[] { new MenuItem("Остановить маркер", delegate { overlay.Quit(); }) });
            tray.Visible = true;
            server.Start();
            Application.Run();
            tray.Visible = false;
            wait.Unregister(null);
            GC.KeepAlive(handle);
        }
        return 0;
    }
}

// ---------- Связь со страницей ----------
// Строки вида «команда|...»:
//   l|номер линии|#rrggbb|x,y,x,y...   точки в долях экрана, продолжают линию
//   m|номер монитора     w|HWND окна     c стереть     q выключиться
// Обратно: ready|версия|ШxВ*,ШxВ (звёздочка у выбранного)   full|1 игра в эксклюзивном полном экране

class Server : IDisposable
{
    readonly TcpListener listener;
    readonly string token;
    readonly Overlay overlay;
    readonly System.Threading.Timer idle;
    TcpClient current;
    volatile bool closed;

    public Server(int port, string token, Overlay overlay)
    {
        this.token = token;
        this.overlay = overlay;
        listener = new TcpListener(IPAddress.Loopback, port);
        // Страницу закрыли или она не подключилась: незачем висеть в памяти.
        idle = new System.Threading.Timer(delegate { overlay.Quit(); }, null, 30000, Timeout.Infinite);
    }

    public void Start()
    {
        listener.Start();
        Thread thread = new Thread(Accept);
        thread.IsBackground = true;
        thread.Start();
    }

    void Accept()
    {
        while (!closed)
        {
            TcpClient client;
            try { client = listener.AcceptTcpClient(); } catch { return; }
            Thread thread = new Thread(delegate () { Serve(client); });
            thread.IsBackground = true;
            thread.Start();
        }
    }

    static bool Allowed(string origin)
    {
        if (origin == "https://grafenters.github.io") return true;
        Uri uri;
        return Uri.TryCreate(origin, UriKind.Absolute, out uri) && uri.Scheme == "http" && uri.Host == "localhost"; // разработка
    }

    void Serve(TcpClient client)
    {
        bool mine = false;
        try
        {
            client.NoDelay = true;
            client.ReceiveTimeout = 5000;
            Stream stream = client.GetStream();
            string request = ReadHead(stream);
            string path = request.Substring(0, request.IndexOf("\r\n", StringComparison.Ordinal));
            string origin = Header(request, "Origin");
            string key = Header(request, "Sec-WebSocket-Key");
            if (path != "GET /" + token + " HTTP/1.1" || key == null || origin == null || !Allowed(origin))
            {
                Write(stream, Encoding.ASCII.GetBytes("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
                return;
            }
            string accept;
            using (SHA1 sha = SHA1.Create())
                accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
            Write(stream, Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"));
            client.ReceiveTimeout = 0;
            TcpClient old = Interlocked.Exchange(ref current, client);
            if (old != null) old.Close();
            mine = true;
            idle.Change(Timeout.Infinite, Timeout.Infinite);
            Send(stream, overlay.Describe());
            Read(stream);
        }
        catch (Exception) { } // оборванное соединение: страница подключится заново
        finally
        {
            client.Close();
            if (mine && Interlocked.CompareExchange(ref current, null, client) == client)
            {
                overlay.Command("c");
                if (!closed) try { idle.Change(20000, Timeout.Infinite); } catch (ObjectDisposedException) { }
            }
        }
    }

    static string ReadHead(Stream stream)
    {
        StringBuilder text = new StringBuilder();
        while (text.Length < 8192)
        {
            int b = stream.ReadByte();
            if (b < 0) break;
            text.Append((char)b);
            if (b == '\n' && text.Length > 3 && text[text.Length - 3] == '\n') return text.ToString();
        }
        throw new IOException();
    }

    static string Header(string request, string name)
    {
        foreach (string line in request.Split('\n'))
            if (line.StartsWith(name + ":", StringComparison.OrdinalIgnoreCase)) return line.Substring(name.Length + 1).Trim();
        return null;
    }

    static byte[] Take(Stream stream, int count)
    {
        byte[] data = new byte[count];
        for (int done = 0; done < count;)
        {
            int n = stream.Read(data, done, count - done);
            if (n <= 0) throw new IOException();
            done += n;
        }
        return data;
    }

    static void Write(Stream stream, byte[] data) { stream.Write(data, 0, data.Length); }

    static void Frame(Stream stream, byte type, byte[] body)
    {
        // Наши ответы короткие, длинных кадров не бывает.
        byte[] data = new byte[body.Length + 2];
        data[0] = (byte)(0x80 | type);
        data[1] = (byte)body.Length;
        body.CopyTo(data, 2);
        Write(stream, data);
    }

    static void Send(Stream stream, string text)
    {
        byte[] body = Encoding.UTF8.GetBytes(text);
        if (body.Length < 126) Frame(stream, 1, body);
    }

    void Read(Stream stream)
    {
        while (true)
        {
            byte[] head = Take(stream, 2);
            int type = head[0] & 15;
            int length = head[1] & 127;
            if (length == 126) { byte[] more = Take(stream, 2); length = more[0] << 8 | more[1]; }
            // Страница шлёт только короткие целые кадры с маской, остальное не наше.
            if (length == 127 || (head[1] & 128) == 0 || (head[0] & 128) == 0) return;
            byte[] mask = Take(stream, 4);
            byte[] body = Take(stream, length);
            for (int i = 0; i < length; i++) body[i] ^= mask[i & 3];
            if (type == 8) return;
            if (type == 9) Frame(stream, 10, length < 126 ? body : new byte[0]);
            if (type != 1) continue;
            string command = Encoding.UTF8.GetString(body);
            if (command == "q") { overlay.Quit(); return; }
            string answer = overlay.Command(command);
            if (answer != null) Send(stream, answer);
        }
    }

    public void Dispose()
    {
        closed = true;
        listener.Stop();
        idle.Dispose();
        TcpClient client = current;
        if (client != null) client.Close();
    }
}

// ---------- Окно поверх игры ----------

class Line
{
    public Color Color;
    public readonly List<PointF> Points = new List<PointF>(); // доли экрана
    public long Last;
}

/// Прозрачное окно размером ровно с линии. Нет линий, нет и окна: игре ничего не мешает.
class Overlay : Form
{
    const int Hold = 2500, Fade = 700, MaxLines = 60, MaxPoints = 3000;
    readonly Dictionary<string, Line> lines = new Dictionary<string, Line>();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly Stopwatch clock = Stopwatch.StartNew();
    Screen screen = Screen.PrimaryScreen;
    IntPtr window;
    bool shown, full, changed;
    IntPtr memory, dib, bits, before;
    int width, height;

    public Overlay()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        timer.Interval = 16;
        timer.Tick += delegate { Draw(); };
    }

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams p = base.CreateParams;
            // Прозрачное, поверх всех, клики проходят насквозь, фокус не забирает, в Alt+Tab не видно.
            p.ExStyle |= 0x80000 | 0x8 | 0x20 | 0x8000000 | 0x80;
            return p;
        }
    }

    public void Quit()
    {
        try { BeginInvoke(new Action(Application.ExitThread)); } catch (InvalidOperationException) { }
    }

    public string Command(string text)
    {
        try { return (string)Invoke(new Func<string>(delegate { return Execute(text.Split('|')); })); }
        catch (InvalidOperationException) { return null; }
    }

    public string Describe()
    {
        return (string)Invoke(new Func<string>(delegate
        {
            StringBuilder text = new StringBuilder("ready|1|");
            foreach (Screen s in Screen.AllScreens)
                text.Append(text[text.Length - 1] == '|' ? "" : ",").Append(s.Bounds.Width).Append('x').Append(s.Bounds.Height).Append(s.DeviceName == screen.DeviceName ? "*" : "");
            return text.ToString();
        }));
    }

    string Execute(string[] p)
    {
        if (p[0] == "c") { lines.Clear(); changed = true; return null; }
        int index;
        if (p[0] == "m" && p.Length == 2 && int.TryParse(p[1], out index))
        {
            Screen[] all = Screen.AllScreens;
            window = IntPtr.Zero;
            if (index >= 0 && index < all.Length) screen = all[index];
            return Describe();
        }
        long id;
        if (p[0] == "w" && p.Length == 2 && long.TryParse(p[1], out id)) { window = new IntPtr(id); return null; }
        if (p[0] != "l" || p.Length != 4 || p[1].Length > 80) return null;

        Line line;
        if (!lines.TryGetValue(p[1], out line))
        {
            if (lines.Count >= MaxLines) return null;
            int rgb;
            if (p[2].Length != 7 || !int.TryParse(p[2].Substring(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out rgb)) return null;
            lines[p[1]] = line = new Line { Color = Color.FromArgb(rgb >> 16 & 255, rgb >> 8 & 255, rgb & 255) };
        }
        string[] numbers = p[3].Split(',');
        for (int i = 0; i + 1 < numbers.Length && line.Points.Count < MaxPoints; i += 2)
        {
            float x, y;
            if (float.TryParse(numbers[i], NumberStyles.Float, CultureInfo.InvariantCulture, out x) && float.TryParse(numbers[i + 1], NumberStyles.Float, CultureInfo.InvariantCulture, out y)
                && x >= 0 && x <= 1 && y >= 0 && y <= 1) line.Points.Add(new PointF(x, y));
        }
        line.Last = clock.ElapsedMilliseconds;
        changed = true;
        timer.Start();

        int state;
        bool now = Native.SHQueryUserNotificationState(out state) == 0 && state == 3;
        if (now == full) return null;
        full = now;
        return "full|" + (full ? 1 : 0);
    }

    Rectangle Area()
    {
        Native.RECT r;
        if (window != IntPtr.Zero && Native.IsWindow(window) && Native.DwmGetWindowAttribute(window, 9, out r, 16) == 0 && r.Right > r.Left && r.Bottom > r.Top)
            return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        return screen.Bounds;
    }

    void Draw()
    {
        long now = clock.ElapsedMilliseconds;
        List<string> old = new List<string>();
        bool fading = false;
        foreach (KeyValuePair<string, Line> pair in lines)
        {
            if (now - pair.Value.Last > Hold + Fade) old.Add(pair.Key);
            else if (now - pair.Value.Last > Hold) fading = true;
        }
        foreach (string id in old) { lines.Remove(id); changed = true; }
        if (lines.Count == 0) { timer.Stop(); HideNow(); return; }
        if (!changed && !fading) return;
        changed = false;

        Rectangle area = Area();
        float thick = Math.Max(4f, area.Height / 220f);
        int pad = (int)(thick * 2) + 3;
        float x1 = 1, y1 = 1, x2 = 0, y2 = 0;
        foreach (Line line in lines.Values)
            foreach (PointF q in line.Points) { x1 = Math.Min(x1, q.X); y1 = Math.Min(y1, q.Y); x2 = Math.Max(x2, q.X); y2 = Math.Max(y2, q.Y); }
        if (x2 < x1) { HideNow(); return; }
        Rectangle box = Rectangle.FromLTRB(
            area.X + (int)(x1 * area.Width) - pad, area.Y + (int)(y1 * area.Height) - pad,
            area.X + (int)(x2 * area.Width) + pad, area.Y + (int)(y2 * area.Height) + pad);
        Reserve(box.Width, box.Height);

        using (Bitmap bitmap = new Bitmap(width, height, width * 4, PixelFormat.Format32bppPArgb, bits))
        using (Graphics g = Graphics.FromImage(bitmap))
        {
            g.SetClip(new Rectangle(0, 0, box.Width, box.Height));
            g.Clear(Color.Transparent);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            foreach (Line line in lines.Values)
            {
                if (line.Points.Count == 0) continue;
                float k = Math.Min(1f, Math.Max(0f, 1f - (now - line.Last - Hold) / (float)Fade));
                PointF[] points = new PointF[Math.Max(2, line.Points.Count)];
                for (int i = 0; i < line.Points.Count; i++)
                    points[i] = new PointF(area.X + line.Points[i].X * area.Width - box.X, area.Y + line.Points[i].Y * area.Height - box.Y);
                if (line.Points.Count == 1) points[1] = new PointF(points[0].X + 0.1f, points[0].Y);
                Stroke(g, points, Color.FromArgb((int)(150 * k), 20, 10, 50), thick * 1.7f);
                Stroke(g, points, Color.FromArgb((int)(255 * k), line.Color), thick);
            }
        }

        Native.POINT at = new Native.POINT(box.X, box.Y), zero = new Native.POINT(0, 0), size = new Native.POINT(box.Width, box.Height);
        Native.BLEND blend = new Native.BLEND { Alpha = 255, Format = 1 };
        Native.UpdateLayeredWindow(Handle, IntPtr.Zero, ref at, ref size, memory, ref zero, 0, ref blend, 2);
        // Игра могла встать выше: каждый раз, когда появляются линии, поднимаемся снова.
        if (!shown) { shown = true; Native.SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40); }
    }

    static void Stroke(Graphics g, PointF[] points, Color color, float thick)
    {
        using (Pen pen = new Pen(color, thick))
        {
            pen.StartCap = pen.EndCap = LineCap.Round;
            pen.LineJoin = LineJoin.Round;
            g.DrawLines(pen, points);
        }
    }

    void HideNow()
    {
        if (!shown) return;
        shown = false;
        Native.ShowWindow(Handle, 0);
        Release(); // картинка во весь экран занимает десятки мегабайт
    }

    void Reserve(int w, int h)
    {
        if (w <= width && h <= height) return;
        w = Math.Max(width, (w + 255) / 256 * 256);
        h = Math.Max(height, (h + 255) / 256 * 256);
        Release();
        Native.HEADER header = new Native.HEADER { Size = 40, Width = w, Height = -h, Planes = 1, Bits = 32 };
        memory = Native.CreateCompatibleDC(IntPtr.Zero);
        dib = Native.CreateDIBSection(memory, ref header, 0, out bits, IntPtr.Zero, 0);
        if (dib == IntPtr.Zero) throw new OutOfMemoryException();
        before = Native.SelectObject(memory, dib);
        width = w;
        height = h;
    }

    void Release()
    {
        if (memory == IntPtr.Zero) return;
        Native.SelectObject(memory, before);
        Native.DeleteObject(dib);
        Native.DeleteDC(memory);
        memory = IntPtr.Zero;
        width = height = 0;
    }

    protected override void Dispose(bool disposing)
    {
        timer.Dispose();
        Release();
        base.Dispose(disposing);
    }
}

static class Native
{
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; public POINT(int x, int y) { X = x; Y = y; } }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLEND { public byte Op, Flags, Alpha, Format; }
    [StructLayout(LayoutKind.Sequential)] public struct HEADER { public int Size, Width, Height; public short Planes, Bits; public int Compression, SizeImage, X, Y, Used, Important; }

    [DllImport("user32")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32")] public static extern bool UpdateLayeredWindow(IntPtr window, IntPtr screen, ref POINT at, ref POINT size, IntPtr source, ref POINT from, int key, ref BLEND blend, int flags);
    [DllImport("user32")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32")] public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32")] public static extern bool IsWindow(IntPtr window);
    [DllImport("dwmapi")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT value, int size);
    [DllImport("shell32")] public static extern int SHQueryUserNotificationState(out int state);
    [DllImport("gdi32")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32")] public static extern IntPtr CreateDIBSection(IntPtr dc, ref HEADER header, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr item);
    [DllImport("gdi32")] public static extern bool DeleteObject(IntPtr item);
    [DllImport("gdi32")] public static extern bool DeleteDC(IntPtr dc);
}
