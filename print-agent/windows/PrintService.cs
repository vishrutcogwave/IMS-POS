using System.ComponentModel;
using System.Drawing.Printing;
using System.Runtime.InteropServices;
using System.Text;

namespace RestaurantPos.PrintBridge;

/// <summary>
/// Prints through an installed Windows queue or the Windows default printer. Thermal style printers are
/// driven with raw ESC/POS so receipts are instant and silent; everything else
/// falls back to GDI, which also uses a non-interactive print controller.
/// </summary>
public sealed class PrintService
{
    private readonly object _gate = new();

    public string? GetDefaultPrinter()
    {
        try
        {
            var size = 0;
            GetDefaultPrinterNames(null, ref size);
            if (size <= 0) return null;
            var buffer = new StringBuilder(size);
            return GetDefaultPrinterNames(buffer, ref size) ? buffer.ToString() : null;
        }
        catch (Exception ex)
        {
            Log.Write($"Could not read the default printer: {ex.Message}");
            return null;
        }
    }

    public bool IsPrinterInstalled(string printerName)
    {
        try
        {
            return new PrinterSettings { PrinterName = printerName }.IsValid;
        }
        catch
        {
            return false;
        }
    }

    public PrintResult PrintTest(BridgeConfig config)
    {
        var printer = GetDefaultPrinter();
        if (string.IsNullOrWhiteSpace(printer))
        {
            return new PrintResult(false, "No default printer is installed or selected in Windows.", null, null);
        }
        if (!IsPrinterInstalled(printer))
        {
            return new PrintResult(false, $"The default printer '{printer}' is not available right now.", printer, null);
        }
        return PrintLines(Array.Empty<ThermalLine>(), "MM80", config.PrintMode, printer, testPrint: true);
    }

    public PrintResult PrintReceipt(IReadOnlyList<ThermalLine> lines,string paperWidth,string requestedMode,string? printerName=null,string receiptDarkness="NORMAL")
    {
        var printer = printerName ?? GetDefaultPrinter();
        if (string.IsNullOrWhiteSpace(printer))
        {
            return new PrintResult(false, "No default printer is installed or selected in Windows.", null, null);
        }
        if (!IsPrinterInstalled(printer))
        {
            return new PrintResult(false, $"The Windows printer '{printer}' is not available right now.", printer, null);
        }
        return PrintLines(lines,paperWidth,requestedMode,printer,testPrint:false,receiptDarkness);
    }

    public PrintResult PrintInvoice(InvoiceRaster raster)
    {
        var printer = GetDefaultPrinter();
        if (string.IsNullOrWhiteSpace(printer) || !IsPrinterInstalled(printer))
        {
            return new PrintResult(false, "Select an available thermal printer as the Windows default.", printer, null);
        }

        lock (_gate)
        {
            try
            {
                PrintRaw(printer, EscPos.BuildRaster(raster));
                return new PrintResult(true, "Invoice sent to the default thermal printer.", printer, "raw");
            }
            catch (Exception ex)
            {
                Log.Write($"Thermal invoice printing to '{printer}' failed: {ex.Message}");
                return new PrintResult(false, $"Thermal invoice printing failed: {ex.Message}", printer, "raw");
            }
        }
    }

    public PrintResult PrintDriverInvoice(DriverInvoice invoice)
    {
        var printer = GetDefaultPrinter();
        if (string.IsNullOrWhiteSpace(printer) || !IsPrinterInstalled(printer))
        {
            return new PrintResult(false, "Select an available Windows default printer.", printer, null);
        }

        lock (_gate)
        {
            try
            {
                DrawInvoicePages(invoice, printer);
                return new PrintResult(true, "Invoice sent to the Windows printer.", printer, "gdi");
            }
            catch (Exception ex)
            {
                Log.Write($"Invoice printing to '{printer}' failed: {ex.Message}");
                return new PrintResult(false, $"Windows invoice printing failed: {ex.Message}", printer, "gdi");
            }
        }
    }

    private static void DrawInvoicePages(DriverInvoice invoice, string printer)
    {
        using var document = new PrintDocument();
        document.PrinterSettings.PrinterName = printer;
        document.PrinterSettings.Copies = 1;
        document.PrintController = new StandardPrintController();
        document.DocumentName = "Item Management Invoice";

        var width = (int)Math.Round(invoice.WidthMm * 100 / 25.4);
        var height = (int)Math.Round(invoice.HeightMm * 100 / 25.4);
        var sizes = document.PrinterSettings.PaperSizes.Cast<PaperSize>().ToArray();
        var paper = sizes.FirstOrDefault(size => Math.Abs(size.Width - width) <= 2 && Math.Abs(size.Height - height) <= 2);
        var landscape = false;
        if (paper is null)
        {
            paper = sizes.FirstOrDefault(size => Math.Abs(size.Width - height) <= 2 && Math.Abs(size.Height - width) <= 2);
            landscape = paper is not null;
        }

        document.DefaultPageSettings.PaperSize = paper ?? new PaperSize("IMS Custom", width, height);
        document.DefaultPageSettings.Landscape = landscape;
        var margin = (float)(invoice.MarginMm * 100 / 25.4);
        var page = 0;
        document.PrintPage += (_, args) =>
        {
            var graphics = args.Graphics ?? throw new InvalidOperationException("The printer returned no graphics surface.");
            var settings = args.PageSettings ?? throw new InvalidOperationException("The printer returned no page settings.");
            var requested = new RectangleF(margin, margin, width - 2 * margin, height - 2 * margin);
            var area = RectangleF.Intersect(requested, settings.PrintableArea);
            if (area.Width <= 0 || area.Height <= 0)
                throw new InvalidOperationException("The Windows printer cannot print on the saved paper size.");

            using var stream = new MemoryStream(invoice.Pages[page], writable: false);
            using var image = Image.FromStream(stream, useEmbeddedColorManagement: false, validateImageData: true);
            var scale = Math.Min(area.Width / image.Width, area.Height / image.Height);
            graphics.DrawImage(image, new RectangleF(
                area.Left - settings.HardMarginX, area.Top - settings.HardMarginY,
                image.Width * scale, image.Height * scale));
            args.HasMorePages = ++page < invoice.Pages.Count;
        };
        document.Print();
    }

    private PrintResult PrintLines(
        IReadOnlyList<ThermalLine> lines,
        string paperWidth,
        string requestedMode,
        string printer,
        bool testPrint,
        string receiptDarkness="NORMAL")
    {
        lock (_gate)
        {
            var mode = (requestedMode ?? "auto").ToLowerInvariant();
            var useRaw = mode == "raw" || (mode != "gdi" && LooksLikeThermal(printer));
            var attempts = new List<string>();

            if (useRaw)
            {
                try
                {
                    var data = testPrint ? EscPos.TestSlip(printer, paperWidth) : EscPos.Build(lines, paperWidth);
                    PrintRaw(printer, data);
                    Log.Write($"Printed {(testPrint ? "test slip" : "receipt")} raw to '{printer}' ({data.Length} bytes).");
                    return new PrintResult(true, "Sent to the default printer.", printer, "raw");
                }
                catch (Exception ex)
                {
                    attempts.Add($"ESC/POS: {ex.Message}");
                    Log.Write($"Raw printing to '{printer}' failed: {ex.Message}");
                    return new PrintResult(false, $"ESC/POS printing failed: {ex.Message}", printer, "raw");
                }
            }

            try
            {
                PrintGdi(printer,lines,paperWidth,testPrint,receiptDarkness);
                Log.Write($"Printed {(testPrint ? "test slip" : "receipt")} with GDI to '{printer}'.");
                return new PrintResult(true, "Sent to the default printer.", printer, "gdi");
            }
            catch (Exception ex)
            {
                attempts.Add($"Windows driver: {ex.Message}");
                Log.Write($"GDI printing to '{printer}' failed: {ex.Message}");
            }

            var detail = attempts.Count > 0 ? string.Join(" | ", attempts) : "The printer rejected the job.";
            return new PrintResult(false, $"The default printer '{printer}' could not print. {detail}", printer, useRaw ? "raw" : "gdi");
        }
    }

    private static bool LooksLikeThermal(string printer)
    {
        var name = printer.ToLowerInvariant();
        return new[] { "pos", "thermal", "receipt", "esc/pos", "escpos", "epson", "star", "tm-", "xp-", "80c", "58c", "kot", "billing" }
            .Any(token => name.Contains(token, StringComparison.Ordinal));
    }

    private static void PrintRaw(string printerName, byte[] data)
    {
        if (!OpenPrinterNames(printerName, out var handle, IntPtr.Zero))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot open the printer.");
        }

        try
        {
            var document = new DocInfo
            {
                DocumentName = "Item Management Receipt",
                DataType = "RAW",
            };
            if (StartDocPrinterNames(handle, 1, document) == 0)
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot start a print job.");
            }

            try
            {
                if (!StartPagePrinter(handle))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot start a printer page.");
                }
                try
                {
                    if (!WritePrinter(handle, data, data.Length, out var written) || written != data.Length)
                    {
                        throw new Win32Exception(Marshal.GetLastWin32Error(), "The printer accepted only part of the receipt.");
                    }
                }
                finally
                {
                    EndPagePrinter(handle);
                }
            }
            finally
            {
                EndDocPrinter(handle);
            }
        }
        finally
        {
            ClosePrinter(handle);
        }
    }

    private static void PrintGdi(string printerName,IReadOnlyList<ThermalLine> lines,string paperWidth,bool testPrint,string receiptDarkness)
    {
        Exception? failure = null;
        var thread = new Thread(() =>
        {
            try
            {
                var docs = testPrint
                    ? new List<ThermalLine>
                    {
                        new() { Text = string.Empty },
                        new() { Text = "ITEM MANAGEMENT", Bold = true, Align = "center", DoubleSize = true },
                        new() { Text = "Print bridge test", Align = "center" },
                        new() { Text = $"Printer: {printerName}" },
                        new() { Text = $"Time: {DateTime.Now:dd MMM yyyy HH:mm:ss}" },
                        new() { Text = "If you can read this, silent printing is ready.", Align = "center" },
                        new() { Text = string.Empty },
                    }
                    : lines.ToList();
                DrawPages(printerName,docs,paperWidth,BridgeConfig.NormalizeReceiptDarkness(receiptDarkness));
            }
            catch (Exception ex)
            {
                failure = ex;
            }
        })
        {
            IsBackground = true,
            Name = "ItemManagementPrintGdi",
        };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        if (!thread.Join(TimeSpan.FromSeconds(60)))
        {
            throw new TimeoutException("The printer did not accept the job within 60 seconds.");
        }
        if (failure is not null) throw failure;
    }

    private static void DrawPages(string printerName,IReadOnlyList<ThermalLine> lines,string paperWidth,string receiptDarkness)
    {
        var columns = EscPos.Columns(paperWidth);
        using var document = new PrintDocument();
        document.PrinterSettings.PrinterName = printerName;
        if (!document.PrinterSettings.IsValid)
        {
            throw new InvalidOperationException($"The printer '{printerName}' is not available.");
        }

        var width = paperWidth == "MM58" ? 228 : 315;
        var qrLines = lines.Count(line => !string.IsNullOrWhiteSpace(line.QrPayload));
        var height = Math.Max(700, 140 + lines.Count * 22 + qrLines * 240);
        try
        {
            document.DefaultPageSettings.PaperSize = new PaperSize("Receipt", width, height);
        }
        catch
        {
            // Some drivers only accept their own paper sizes; use the default.
        }
        // Leave a thermal-head safe area on both edges; many Windows printer
        // queues report a nominal width wider than their actual printable head.
        document.DefaultPageSettings.Margins = new Margins(10, 10, 8, 8);
        document.PrintController = new StandardPrintController();
        document.DocumentName = "Item Management Receipt";

        var index = 0;
        document.PrintPage += (_, args) =>
        {
            var graphics = args.Graphics;
            if (graphics is null)
            {
                args.HasMorePages = false;
                return;
            }
            var settings = args.PageSettings ?? throw new InvalidOperationException("Printer page settings are unavailable.");
            // Coordinates below are physical page coordinates in hundredths of an inch.
            // The driver starts its graphics surface at the hardware margin.
            graphics.TranslateTransform(-settings.HardMarginX,-settings.HardMarginY);
            graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.SingleBitPerPixelGridFit;
            var requested = new RectangleF(10,8,width-20,Math.Max(1,args.PageBounds.Height-16));
            var area = RectangleF.Intersect(requested,settings.PrintableArea);
            if(area.Width < 80 || area.Height < 30)
                throw new InvalidOperationException("The driver reports an insufficient printable area for this paper width.");
            var y = area.Top;
            var bottom = area.Bottom;
            void DrawStyled(string value,Font drawFont,RectangleF bounds,StringFormat format,bool receipt)
            {
                graphics.DrawString(value,drawFont,Brushes.Black,bounds,format);
                if(!receipt || receiptDarkness=="NORMAL") return;
                (float X,float Y)[] offsets=receiptDarkness=="DARKER"
                    ? [(0.5f,0f),(0f,0.5f),(0.5f,0.5f),(-0.5f,0.5f)]
                    : [(0.5f,0f),(0f,0.5f)];
                foreach(var offset in offsets)
                    graphics.DrawString(value,drawFont,Brushes.Black,new RectangleF(bounds.X+offset.X,bounds.Y+offset.Y,bounds.Width,bounds.Height),format);
            }

            while (index < lines.Count)
            {
                var line = lines[index];
                if (line.Rule)
                {
                    if(y+13 > bottom && index>0) { args.HasMorePages=true; return; }
                    float ruleHeight = line.Bold ? 1.7f : 1f;
                    var ruleY = y + 6f;
                    using var pen = new Pen(Brushes.Black, ruleHeight);
                    graphics.DrawLine(pen, area.Left, ruleY, area.Right, ruleY);
                    y += 13f;
                    index++;
                    continue;
                }
                if (!string.IsNullOrWhiteSpace(line.QrPayload))
                {
                    var matrix = QrCode.Matrix(line.QrPayload);
                    var quiet = 4;
                    var module = Math.Min(4f, area.Width / (matrix.Length + quiet * 2));
                    var symbolSize = (matrix.Length + quiet * 2) * module;
                    if (y + symbolSize > bottom && index > 0)
                    {
                        args.HasMorePages = true;
                        return;
                    }
                    var left = area.Left + (area.Width - symbolSize) / 2;
                    graphics.FillRectangle(Brushes.White, left, y, symbolSize, symbolSize);
                    for (var row = 0; row < matrix.Length; row++)
                    for (var column = 0; column < matrix.Length; column++)
                        if (matrix[row][column])
                            graphics.FillRectangle(Brushes.Black, left + (column + quiet) * module,
                                y + (row + quiet) * module, module, module);
                    y += symbolSize + 8;
                    index++;
                    continue;
                }
                var text = line.Text ?? string.Empty;
                var doubleSize = line.DoubleSize && text.Length <= columns / 2;
                bool receiptFont=string.Equals(line.FontFamily,"Arial",StringComparison.OrdinalIgnoreCase);
                var fontStyle=line.Bold?FontStyle.Bold:FontStyle.Regular;
                using var font = new Font(line.FontFamily ?? "Consolas",line.FontSize ?? (doubleSize ? 12f : 8.5f),fontStyle,GraphicsUnit.Point);
                var lineHeight = font.GetHeight(graphics) + 1;
                if (y + lineHeight > bottom && index > 0)
                {
                    args.HasMorePages = true;
                    return;
                }

                if (line.Cells is { Count: > 0 } cells)
                {
                    var cellRects = new List<(ThermalCell Cell,RectangleF Bounds)>();
                    float x=area.Left;
                    foreach(var cell in cells)
                    {
                        float cellWidth=area.Width*cell.WidthPercent/100f;
                        cellRects.Add((cell,new RectangleF(x,y,cellWidth,bottom-y)));
                        x+=cellWidth;
                    }
                    float rowHeight=lineHeight;
                    foreach(var (cell,bounds) in cellRects)
                    {
                        var measured=graphics.MeasureString(cell.Text,font,new SizeF(Math.Max(1,bounds.Width-3),10000));
                        rowHeight=Math.Max(rowHeight,measured.Height);
                    }
                    if(y+rowHeight+1>bottom && index>0) { args.HasMorePages=true; return; }
                    foreach(var (cell,bounds) in cellRects)
                    {
                        if(cell.Text.Length==0) continue;
                        using var format=new StringFormat { Alignment=cell.Align switch { "right"=>StringAlignment.Far,"center"=>StringAlignment.Center,_=>StringAlignment.Near },LineAlignment=StringAlignment.Near,Trimming=StringTrimming.Word };
                        Font cellFont=font;
                        Font? fittedFont=null;
                        float cellFontSize=line.FontSize??8.5f;
                        if(cell.Align!="left")
                        {
                            while(cellFontSize>7f && graphics.MeasureString(cell.Text,cellFont).Width>bounds.Width-3)
                            { cellFontSize-=.25f; fittedFont?.Dispose(); fittedFont=new Font(line.FontFamily??"Arial",cellFontSize,fontStyle,GraphicsUnit.Point); cellFont=fittedFont; }
                        }
                        var cellSize=graphics.MeasureString(cell.Text,cellFont,new SizeF(Math.Max(1,bounds.Width-3),Math.Max(1,bounds.Height)),format);
                        rowHeight=Math.Max(rowHeight,cellSize.Height);
                        DrawStyled(cell.Text,cellFont,new RectangleF(bounds.X,bounds.Y,Math.Max(1,bounds.Width-3),rowHeight+1),format,receiptFont);
                        fittedFont?.Dispose();
                    }
                    y+=rowHeight+1;
                    index++;
                    continue;
                }
                if(line.LeftText is not null || line.RightText is not null)
                {
                    float split=area.Left+area.Width*.56f;
                    float leftWidth=split-area.Left-4;
                    var leftParts=string.IsNullOrEmpty(line.LeftText)?new List<string>():WrapMeasured(graphics,line.LeftText,font,leftWidth);
                    if(y+Math.Max(lineHeight,leftParts.Count*lineHeight)>bottom && index>0)
                    { args.HasMorePages=true; return; }
                    for(int part=0;part<leftParts.Count;part++)
                        DrawStyled(leftParts[part],font,new RectangleF(area.Left,y+part*lineHeight,leftWidth,lineHeight),StringFormat.GenericDefault,receiptFont);
                    if(!string.IsNullOrEmpty(line.RightText))
                    {
                        float rightWidth=area.Right-split;
                        float size=line.FontSize??8.5f;
                        Font? fittedRight=null;
                        while(size>7f && graphics.MeasureString(line.RightText,fittedRight??font).Width>rightWidth-3)
                        { size-=.25f; fittedRight?.Dispose(); fittedRight=new Font(line.FontFamily??"Arial",size,fontStyle,GraphicsUnit.Point); }
                        using var rightFormat=new StringFormat { Alignment=StringAlignment.Far,LineAlignment=StringAlignment.Near,Trimming=StringTrimming.EllipsisCharacter };
                        DrawStyled(line.RightText,fittedRight??font,new RectangleF(split,y,rightWidth,lineHeight),rightFormat,receiptFont);
                        fittedRight?.Dispose();
                    }
                    y+=Math.Max(lineHeight,leftParts.Count*lineHeight);
                    index++;
                    continue;
                }
                if (text.Length > 0)
                {
                    var wrapped=WrapMeasured(graphics,text,font,area.Width);
                    float wrappedHeight=wrapped.Count*lineHeight;
                    if(y+wrappedHeight>bottom && index>0) { args.HasMorePages=true; return; }
                    foreach(var part in wrapped)
                    {
                        var alignment=line.Align switch { "center"=>StringAlignment.Center,"right"=>StringAlignment.Far,_=>StringAlignment.Near };
                        using var format=new StringFormat { Alignment=alignment,LineAlignment=StringAlignment.Near,Trimming=StringTrimming.None };
                        DrawStyled(part,font,new RectangleF(area.Left,y,area.Width,lineHeight),format,receiptFont);
                        y+=lineHeight;
                    }
                }
                else y+=lineHeight;
                index++;
            }

            args.HasMorePages = index < lines.Count;
        };

        document.Print();
    }

    private static List<string> WrapMeasured(Graphics graphics,string text,Font font,float maxWidth)
    {
        var result=new List<string>();
        string current=string.Empty;
        foreach(string word in text.Split(' ',StringSplitOptions.RemoveEmptyEntries))
        {
            string candidate=current.Length==0?word:current+" "+word;
            if(graphics.MeasureString(candidate,font).Width<=maxWidth) { current=candidate; continue; }
            if(current.Length>0) { result.Add(current); current=string.Empty; }
            string remaining=word;
            while(remaining.Length>0 && graphics.MeasureString(remaining,font).Width>maxWidth)
            {
                int take=remaining.Length;
                while(take>1 && graphics.MeasureString(remaining[..take],font).Width>maxWidth) take--;
                result.Add(remaining[..take]); remaining=remaining[take..];
            }
            current=remaining;
        }
        if(current.Length>0) result.Add(current);
        if(result.Count==0) result.Add(string.Empty);
        return result;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private sealed class DocInfo
    {
        [MarshalAs(UnmanagedType.LPWStr)]
        public string DocumentName = string.Empty;

        [MarshalAs(UnmanagedType.LPWStr)]
        public string? OutputFile;

        [MarshalAs(UnmanagedType.LPWStr)]
        public string DataType = "RAW";
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool OpenPrinterNames(string printerName, out IntPtr printer, IntPtr defaults);

    [DllImport("winspool.drv", EntryPoint = "ClosePrinter", SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr printer);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern int StartDocPrinterNames(IntPtr printer, int level, DocInfo document);

    [DllImport("winspool.drv", EntryPoint = "EndDocPrinter", SetLastError = true)]
    private static extern bool EndDocPrinter(IntPtr printer);

    [DllImport("winspool.drv", EntryPoint = "StartPagePrinter", SetLastError = true)]
    private static extern bool StartPagePrinter(IntPtr printer);

    [DllImport("winspool.drv", EntryPoint = "EndPagePrinter", SetLastError = true)]
    private static extern bool EndPagePrinter(IntPtr printer);

    [DllImport("winspool.drv", EntryPoint = "WritePrinter", SetLastError = true)]
    private static extern bool WritePrinter(IntPtr printer, byte[] bytes, int count, out int written);

    [DllImport("winspool.drv", EntryPoint = "GetDefaultPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool GetDefaultPrinterNames(StringBuilder? buffer, ref int size);
}
