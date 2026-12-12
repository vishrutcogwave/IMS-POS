using System.Text;

namespace RestaurantPos.PrintBridge;

/// <summary>Small local byte-mode QR encoder for amount-specific UPI payloads.</summary>
internal static class QrCode
{
    public static bool[][] Matrix(string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        var version = bytes.Length <= 78 ? 4 : 5;
        var dataCount = version == 4 ? 80 : 108;
        var eccCount = version == 4 ? 20 : 26;
        if (bytes.Length > 106) throw new InvalidOperationException("The UPI payment QR payload is too long.");

        var bits = new List<int>();
        void Append(int value, int count)
        {
            for (var i = count - 1; i >= 0; i--) bits.Add((value >> i) & 1);
        }
        Append(4, 4);
        Append(bytes.Length, 8);
        foreach (var value in bytes) Append(value, 8);
        for (var i = 0; i < Math.Min(4, dataCount * 8 - bits.Count); i++) bits.Add(0);
        while (bits.Count % 8 != 0) bits.Add(0);
        var data = new List<byte>();
        for (var i = 0; i < bits.Count; i += 8)
        {
            var value = 0;
            for (var j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
            data.Add((byte)value);
        }
        for (var pad = 0; data.Count < dataCount; pad++) data.Add((byte)(pad % 2 == 0 ? 0xEC : 0x11));
        var codewords = data.Concat(Remainder(data, eccCount)).ToArray();

        var size = version * 4 + 17;
        var matrix = Enumerable.Range(0, size).Select(_ => new bool[size]).ToArray();
        var function = Enumerable.Range(0, size).Select(_ => new bool[size]).ToArray();
        void Set(int x, int y, bool value)
        {
            if (x < 0 || y < 0 || x >= size || y >= size) return;
            matrix[y][x] = value;
            function[y][x] = true;
        }
        void Finder(int cx, int cy)
        {
            for (var dy = -1; dy <= 7; dy++)
            for (var dx = -1; dx <= 7; dx++)
            {
                var on = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6 &&
                    (dx == 0 || dx == 6 || dy == 0 || dy == 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
                Set(cx + dx, cy + dy, on);
            }
        }
        Finder(0, 0); Finder(size - 7, 0); Finder(0, size - 7);
        for (var i = 8; i < size - 8; i++) { Set(i, 6, i % 2 == 0); Set(6, i, i % 2 == 0); }
        void Align(int cx, int cy)
        {
            for (var dy = -2; dy <= 2; dy++)
            for (var dx = -2; dx <= 2; dx++) Set(cx + dx, cy + dy, Math.Max(Math.Abs(dx), Math.Abs(dy)) != 1);
        }
        var positions = version == 4 ? new[] { 6, 26 } : new[] { 6, 30 };
        foreach (var x in positions)
        foreach (var y in positions)
            if (!(x == 6 && y == 6) && !(x == 6 && y == size - 7) && !(x == size - 7 && y == 6)) Align(x, y);
        for (var i = 0; i < 15; i++)
        {
            var a = i < 6 ? (8, i) : i < 8 ? (8, i + 1) : i == 8 ? (7, 8) : (14 - i, 8);
            var b = i < 8 ? (size - 1 - i, 8) : (8, size - 15 + i);
            Set(a.Item1, a.Item2, false); Set(b.Item1, b.Item2, false);
        }
        Set(8, size - 8, true);
        var bitIndex = 0;
        for (var right = size - 1; right >= 1; right -= 2)
        {
            if (right == 6) right--;
            for (var vert = 0; vert < size; vert++)
            {
                var y = ((right + 1) & 2) == 0 ? size - 1 - vert : vert;
                for (var j = 0; j < 2; j++)
                {
                    var x = right - j;
                    if (function[y][x]) continue;
                    var bit = bitIndex < codewords.Length * 8 && ((codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1) != 0;
                    bitIndex++;
                    matrix[y][x] = (x + y) % 2 == 0 ? !bit : bit;
                }
            }
        }
        var formatData = 1 << 3;
        var rem = formatData << 10;
        for (var i = 14; i >= 10; i--) if (((rem >> i) & 1) != 0) rem ^= 0x537 << (i - 10);
        var format = ((formatData << 10) | rem) ^ 0x5412;
        bool FormatBit(int i) => ((format >> i) & 1) != 0;
        for (var i = 0; i <= 5; i++) Set(8, i, FormatBit(i));
        Set(8, 7, FormatBit(6)); Set(8, 8, FormatBit(7)); Set(7, 8, FormatBit(8));
        for (var i = 9; i < 15; i++) Set(14 - i, 8, FormatBit(i));
        for (var i = 0; i < 8; i++) Set(size - 1 - i, 8, FormatBit(i));
        for (var i = 8; i < 15; i++) Set(8, size - 15 + i, FormatBit(i));
        Set(8, size - 8, true);
        return matrix;
    }

    private static int Multiply(int x, int y)
    {
        var result = 0;
        for (var i = 7; i >= 0; i--)
        {
            result = (result << 1) ^ ((result >> 7) * 0x11D);
            result ^= ((y >> i) & 1) * x;
        }
        return result;
    }

    private static byte[] Remainder(IReadOnlyList<byte> data, int degree)
    {
        var divisor = new int[degree];
        divisor[degree - 1] = 1;
        var root = 1;
        for (var i = 0; i < degree; i++)
        {
            for (var j = 0; j < degree; j++)
            {
                divisor[j] = Multiply(divisor[j], root);
                if (j + 1 < degree) divisor[j] ^= divisor[j + 1];
            }
            root = Multiply(root, 2);
        }
        var output = new int[degree];
        foreach (var value in data)
        {
            var factor = value ^ output[0];
            Array.Copy(output, 1, output, 0, degree - 1);
            output[^1] = 0;
            for (var i = 0; i < degree; i++) output[i] ^= Multiply(divisor[i], factor);
        }
        return output.Select(value => (byte)value).ToArray();
    }
}
