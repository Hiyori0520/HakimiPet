using System.Drawing;
using System.Drawing.Drawing2D;
using Forms = System.Windows.Forms;

namespace HakimiPet.Host.Services;

/// <summary>
/// Modern flat rounded WinForms ContextMenuStrip renderer for the System Tray menu,
/// dynamically styled to match HakimiPet's active dark/light theme and custom accent color.
/// </summary>
public sealed class ThemedMenuRenderer : Forms.ToolStripProfessionalRenderer
{
    private static readonly Font MenuFont = new("Microsoft YaHei UI", 9.5f, FontStyle.Regular);

    private readonly bool _isLight;
    private readonly Color _bg;
    private readonly Color _border;
    private readonly Color _hoverFill;
    private readonly Color _accent;
    private readonly Color _text;
    private readonly Color _mutedText;
    private readonly Color _separator;

    public ThemedMenuRenderer(string themeId, string? customHex)
        : base(new FlatColorTable(IsLightTheme(themeId)))
    {
        _isLight = IsLightTheme(themeId);
        _accent = ResolveAccentColor(themeId, customHex);

        if (_isLight)
        {
            _bg = Color.FromArgb(250, 248, 255);
            _border = Color.FromArgb(220, 212, 240);
            _hoverFill = Color.FromArgb(34, _accent);
            _text = Color.FromArgb(30, 22, 51);
            _mutedText = Color.FromArgb(116, 104, 144);
            _separator = Color.FromArgb(232, 226, 245);
        }
        else
        {
            _bg = Color.FromArgb(22, 18, 36);
            _border = Color.FromArgb(62, 50, 92);
            _hoverFill = Color.FromArgb(52, _accent);
            _text = Color.FromArgb(245, 242, 255);
            _mutedText = Color.FromArgb(164, 152, 194);
            _separator = Color.FromArgb(46, 38, 70);
        }

        RoundedEdges = false;
    }

    public static bool IsLightTheme(string? themeId) =>
        themeId is "lavender_mist" or "cloud_snow" or "rose_cream";

    public static Color ResolveAccentColor(string? themeId, string? customHex)
    {
        if (!string.IsNullOrWhiteSpace(customHex))
        {
            try { return ColorTranslator.FromHtml(customHex.Trim()); } catch { /* fallback */ }
        }
        return themeId switch
        {
            "lavender_mist" => Color.FromArgb(124, 58, 237),
            "sakura_pink" => Color.FromArgb(244, 114, 182),
            "cyber_cyan" => Color.FromArgb(56, 189, 248),
            "emerald_mint" => Color.FromArgb(16, 185, 129),
            "sunset_amber" => Color.FromArgb(245, 158, 11),
            "cloud_snow" => Color.FromArgb(37, 99, 235),
            "rose_cream" => Color.FromArgb(225, 29, 72),
            _ => Color.FromArgb(168, 85, 247),
        };
    }

    public static void ApplyToMenu(Forms.ContextMenuStrip menu, string themeId, string? customHex)
    {
        var renderer = new ThemedMenuRenderer(themeId, customHex);
        menu.Renderer = renderer;
        menu.ShowImageMargin = true;
        menu.BackColor = renderer._bg;
        menu.ForeColor = renderer._text;
        menu.Font = MenuFont;
        menu.Padding = new Forms.Padding(4, 6, 4, 6);

        void StyleDropDowns(Forms.ToolStripItemCollection items)
        {
            foreach (Forms.ToolStripItem item in items)
            {
                if (item is Forms.ToolStripMenuItem mi)
                {
                    mi.ForeColor = mi.Enabled ? renderer._text : renderer._mutedText;
                    mi.Padding = new Forms.Padding(2, 4, 4, 4);
                    if (mi.HasDropDownItems && mi.DropDown is Forms.ToolStripDropDownMenu ddm)
                    {
                        ddm.Renderer = renderer;
                        ddm.BackColor = renderer._bg;
                        ddm.ForeColor = renderer._text;
                        ddm.Padding = new Forms.Padding(4, 5, 4, 5);
                        StyleDropDowns(mi.DropDownItems);
                    }
                }
            }
        }
        StyleDropDowns(menu.Items);
    }

    protected override void OnRenderToolStripBackground(Forms.ToolStripRenderEventArgs e)
    {
        using var b = new SolidBrush(_bg);
        e.Graphics.FillRectangle(b, e.AffectedBounds);
    }

    protected override void OnRenderImageMargin(Forms.ToolStripRenderEventArgs e)
    {
        using var b = new SolidBrush(_bg);
        e.Graphics.FillRectangle(b, e.AffectedBounds);
    }

    protected override void OnRenderToolStripBorder(Forms.ToolStripRenderEventArgs e)
    {
        using var p = new Pen(_border, 1);
        var r = new Rectangle(0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1);
        e.Graphics.DrawRectangle(p, r);
    }

    protected override void OnRenderMenuItemBackground(Forms.ToolStripItemRenderEventArgs e)
    {
        if (!e.Item.Enabled || (!e.Item.Selected && !e.Item.Pressed)) return;
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        var rect = new Rectangle(4, 1, e.Item.Width - 8, e.Item.Height - 2);
        using var path = RoundedRect(rect, 7);
        using var fill = new SolidBrush(_hoverFill);
        using var border = new Pen(Color.FromArgb(110, _accent), 1);
        e.Graphics.FillPath(fill, path);
        e.Graphics.DrawPath(border, path);
    }

    protected override void OnRenderItemText(Forms.ToolStripItemTextRenderEventArgs e)
    {
        e.TextColor = e.Item.Enabled ? _text : _mutedText;
        base.OnRenderItemText(e);
    }

    protected override void OnRenderSeparator(Forms.ToolStripSeparatorRenderEventArgs e)
    {
        var y = e.Item.Height / 2;
        using var pen = new Pen(_separator, 1);
        e.Graphics.DrawLine(pen, 12, y, e.Item.Width - 12, y);
    }

    protected override void OnRenderItemCheck(Forms.ToolStripItemImageRenderEventArgs e)
    {
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        var r = new Rectangle(e.ImageRectangle.Left + 2, e.ImageRectangle.Top + 2, 15, 15);
        using var path = RoundedRect(r, 4);
        using var fill = new SolidBrush(_accent);
        e.Graphics.FillPath(fill, path);

        using var checkPen = new Pen(Color.White, 1.8f)
        {
            StartCap = LineCap.Round,
            EndCap = LineCap.Round,
        };
        e.Graphics.DrawLines(checkPen, new[]
        {
            new Point(r.Left + 3, r.Top + 8),
            new Point(r.Left + 6, r.Top + 11),
            new Point(r.Left + 12, r.Top + 4),
        });
    }

    protected override void OnRenderArrow(Forms.ToolStripArrowRenderEventArgs e)
    {
        e.ArrowColor = _mutedText;
        base.OnRenderArrow(e);
    }

    private static GraphicsPath RoundedRect(Rectangle bounds, int radius)
    {
        var d = radius * 2;
        var path = new GraphicsPath();
        path.AddArc(bounds.Left, bounds.Top, d, d, 180, 90);
        path.AddArc(bounds.Right - d, bounds.Top, d, d, 270, 90);
        path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
        path.AddArc(bounds.Left, bounds.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private sealed class FlatColorTable : Forms.ProfessionalColorTable
    {
        private readonly Color _bg;
        public FlatColorTable(bool light) => _bg = light ? Color.FromArgb(250, 248, 255) : Color.FromArgb(22, 18, 36);
        public override Color ToolStripDropDownBackground => _bg;
        public override Color ImageMarginGradientBegin => _bg;
        public override Color ImageMarginGradientMiddle => _bg;
        public override Color ImageMarginGradientEnd => _bg;
    }
}
