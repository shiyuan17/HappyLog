using Microsoft.Win32;
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;

internal static class Setup
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 2 && (args.Length != 3 || args[2] != "/NS")) return 2;
        try
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Setup.xaml"))
            {
                var window = (Window)XamlReader.Load(stream);
                SetTheme(window);
                var options = args.Length == 3 ? "/NS " : "";
                return Run(window, args[0], "/S /HLUI /R " + options + "/D=" + Path.GetFullPath(args[1]));
            }
        }
        catch (Exception)
        {
            MessageBox.Show("无法打开安装界面，请重新下载安装包。", "安装 HappyLog",
                MessageBoxButton.OK, MessageBoxImage.Error);
            return 2;
        }
    }

    private static void SetTheme(Window window)
    {
        bool dark = Equals(Registry.GetValue(
            @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
            "AppsUseLightTheme", 1), 0);
        window.Resources["Sky"] = ColorConverter.ConvertFromString(dark ? "#1665BA" : "#C6EBFF");
        window.Resources["Surface"] = ColorConverter.ConvertFromString(dark ? "#172E56" : "#FFFFFF");
        window.Resources["Ink"] = dark ? Brushes.White : Brushes.MidnightBlue;
        window.Resources["Lines"] = dark ? Brushes.DeepSkyBlue : Brushes.CornflowerBlue;
        window.Resources["Detail"] = dark ? Brushes.AliceBlue : Brushes.DarkSlateGray;
    }

    private static int Run(Window window, string installer, string arguments)
    {
        var install = (Button)window.FindName("Install");
        var close = (Button)window.FindName("Exit");
        var progress = (StackPanel)window.FindName("Progress");
        var status = (TextBlock)window.FindName("Status");
        var subtitle = (TextBlock)window.FindName("Subtitle");
        var version = (TextBlock)window.FindName("Version");
        version.Text = "版本 " + FileVersionInfo.GetVersionInfo(installer).ProductVersion;

        int result = 1;
        bool busy = false;
        window.MouseLeftButtonDown += delegate { window.DragMove(); };
        window.Closing += (sender, eventArgs) => eventArgs.Cancel = busy;
        close.Click += delegate { window.Close(); };
        install.Click += async delegate
        {
            if (busy) return;
            busy = true;
            close.Visibility = install.Visibility = Visibility.Collapsed;
            progress.Visibility = Visibility.Visible;
            subtitle.Text = "读懂日志，快速定位问题";
            status.Text = "正在安装 HappyLog 及所需组件…";
            try
            {
                result = await Task.Run(() =>
                {
                    var info = new ProcessStartInfo(installer, arguments)
                    {
                        UseShellExecute = false
                    };
                    using (var worker = Process.Start(info))
                    {
                        worker.WaitForExit();
                        return worker.ExitCode;
                    }
                });
            }
            catch (Win32Exception)
            {
                result = 2;
            }
            if (result == 0)
            {
                var bar = (ProgressBar)window.FindName("Bar");
                bar.IsIndeterminate = false;
                bar.Value = 100;
                status.Text = "安装完成，正在启动 HappyLog…";
                await Task.Delay(800);
                busy = false;
                window.Close();
                return;
            }
            subtitle.Text = result == 10 ? "请先保存工作并退出 HappyLog，再重试。"
                : result == 11 ? "无法安装 WebView2 运行组件，请检查系统权限后重试。"
                : "安装失败，请检查磁盘空间和安装权限后重试。";
            install.Content = "重试";
            progress.Visibility = Visibility.Collapsed;
            close.Visibility = install.Visibility = Visibility.Visible;
            busy = false;
            install.Focus();
        };
        window.ShowDialog();
        return result;
    }
}
