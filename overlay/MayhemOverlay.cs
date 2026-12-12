using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

public class Augment {
    public string name {get;set;}
    public string tier {get;set;}
    public int rank {get;set;}
}
public class CardData {
    public bool active {get;set;}
    public string session {get;set;}
    public string champion {get;set;}
    public Augment[] rows {get;set;}
    public BuildItem[] items {get;set;}
    public BuildItem[] boots {get;set;}
    public BuildItem[] others {get;set;}
    public BuildItem[] starter {get;set;}
    public double? coreRate {get;set;}
    public double? starterRate {get;set;}
}
public class Hit {
    public Augment Augment;
    public RectangleF Box;
    public bool Exact;
    public int Slot;
    public float? CardTop;
    public float X { get { return Box.Left + Box.Width / 2; } }
    public float Y { get { return Box.Top + Box.Height / 2; } }
}

public sealed class CardReader {
    readonly OcrEngine engine;
    readonly Dictionary<string,Augment> names;
    Size layoutSize;
    float center, step, titleY, titleHeight;
    int columns=3, nextGuess=3;
    DateTime nextLayoutCheck;
    readonly Rectangle[] savedBounds = new Rectangle[4];
    readonly byte[][] savedPixels = new byte[4][];
    readonly Hit[] savedHits = new Hit[4];
    public CardReader(OcrEngine engine, Augment[] ranks) {
        this.engine = engine;
        names = ranks.GroupBy(a=>Normalize(a.name)).Where(g=>g.Key.Length>0 && g.Count()==1)
            .ToDictionary(g=>g.Key,g=>g.First());
    }
    static string Normalize(string text) {
        var letters = new string(text.Normalize(NormalizationForm.FormKC).Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant();
        return letters.Length==0 ? text.Trim() : letters;
    }
    static RectangleF Bounds(OcrWord word) {
        var r = word.BoundingRect;
        return new RectangleF((float)r.X,(float)r.Y,(float)r.Width,(float)r.Height);
    }
    static IEnumerable<List<OcrWord>> Runs(OcrResult result) {
        foreach (var line in result.Lines) {
            var run = new List<OcrWord>();
            foreach (var w in line.Words) {
                var current = Bounds(w);
                if (run.Count>0) {
                    var last=Bounds(run[run.Count-1]);
                    if (current.Left-last.Right > Math.Max(current.Height,last.Height)*1.8 || current.Right < last.Left) {
                        yield return run; run=new List<OcrWord>();
                    }
                }
                run.Add(w);
            }
            if (run.Count>0) yield return run;
        }
    }
    internal static async Task<OcrResult> Recognize(OcrEngine engine,Bitmap frame) {
        var rect = new Rectangle(Point.Empty,frame.Size);
        var locked = frame.LockBits(rect,ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
        var bytes = new byte[frame.Width*frame.Height*4];
        try { Marshal.Copy(locked.Scan0,bytes,0,bytes.Length); }
        finally { frame.UnlockBits(locked); }
        using (var bitmap = SoftwareBitmap.CreateCopyFromBuffer(bytes.AsBuffer(),BitmapPixelFormat.Bgra8,frame.Width,frame.Height,BitmapAlphaMode.Ignore)) {
            return await engine.RecognizeAsync(bitmap);
        }
    }
    async Task<List<Hit>> Scan(Bitmap frame,bool isolatedTitle=false) {
        var result=await Recognize(engine,frame);
        var hits = new List<Hit>();
        var lines = new List<KeyValuePair<string,RectangleF>>();
        foreach (var run in Runs(result)) {
            string text = Normalize(string.Concat(run.Select(w=>w.Text)));
            var box=run.Select(Bounds).Aggregate(RectangleF.Union);
            lines.Add(new KeyValuePair<string,RectangleF>(text,box));
            AddHit(text,box,hits,isolatedTitle);
        }
        // Some longer card names wrap across two centered lines.
        foreach(var a in lines) foreach(var b in lines) {
            float gap=b.Value.Top-a.Value.Bottom;
            if (gap < -2 || gap > a.Value.Height*.9 || Math.Abs((a.Value.Left+a.Value.Right)-(b.Value.Left+b.Value.Right))>a.Value.Height*3) continue;
            AddHit(a.Key+b.Key,RectangleF.Union(a.Value,b.Value),hits,isolatedTitle);
        }
        // Windows OCR returns deskewed word coordinates; compare titles in game coordinates.
        double angle=result.TextAngle.GetValueOrDefault()*Math.PI/180;
        if(angle!=0){
            float cos=(float)Math.Cos(angle), sin=(float)Math.Sin(angle);
            foreach(var hit in hits){
                float x=hit.X-frame.Width*.5f, y=hit.Y-frame.Height*.5f;
                var box=hit.Box;
                box.X=frame.Width*.5f+x*cos-y*sin-box.Width*.5f;
                box.Y=frame.Height*.5f+x*sin+y*cos-box.Height*.5f;
                hit.Box=box;
            }
        }
        return hits;
    }
    void AddHit(string text,RectangleF bounds,List<Hit> hits,bool isolatedTitle) {
        Augment augment;
        bool exact = names.TryGetValue(text,out augment);
        if(!exact) {
            if(text.Length<(isolatedTitle?4:5) || text.Length>18) return;
            // Accept an OCR typo only when exactly one catalog name is possible.
            foreach(var entry in names) {
                if(text.Length==4 && entry.Key.Length!=4)continue;
                if(!OneEdit(text,entry.Key))continue;
                if(augment!=null)return;
                augment=entry.Value;
            }
        }
        if(augment!=null)hits.Add(new Hit{Augment=augment,Box=bounds,Exact=exact});
    }
    static bool OneEdit(string a,string b) {
        if(Math.Abs(a.Length-b.Length)>1)return false;
        int i=0,j=0,errors=0;
        while(i<a.Length && j<b.Length){
            if(a[i]==b[j]){i++;j++;continue;}
            if(++errors>1)return false;
            if(a.Length>=b.Length)i++;
            if(b.Length>=a.Length)j++;
        }
        return errors+(a.Length-i)+(b.Length-j)<=1;
    }
    static float GuessSpacing(Size size,int count) {
        return Math.Min(size.Width/(count+.3f),size.Height*.46f);
    }
    // Fit a centered row to OCR anchors. Four cards straddle the center, while three have a middle title.
    static Hit[] FitRow(List<Hit> hits,Size size,int minColumns=3,int maxColumns=4) {
        Hit[] best=null;
        int bestCount=0;
        double bestError=double.MaxValue;
        foreach(var left in hits)foreach(var right in hits.Where(h=>h.X>left.X && h.Augment!=left.Augment)){
            float tolerance=Math.Max(size.Height*.022f,Math.Max(left.Box.Height,right.Box.Height)*.85f);
            if(Math.Abs(left.Y-right.Y)>tolerance)continue;
            for(int count=minColumns;count<=maxColumns;count++)
            for(int a=0;a<count-1;a++)for(int b=a+1;b<count;b++){
                float spacing=(right.X-left.X)/(b-a);
                if(spacing<Math.Min(size.Width*.09f,size.Height*.20f) || spacing>size.Width/(count-.65f))continue;
                float start=left.X-a*spacing, mid=start+(count-1)*spacing*.5f;
                if(start<0 || start+(count-1)*spacing>=size.Width || Math.Abs(mid-size.Width*.5f)>Math.Min(size.Width*.065f,spacing*.30f))continue;
                var slots=new Hit[count];
                var distances=Enumerable.Repeat(double.MaxValue,count).ToArray();
                float y=(left.Y+right.Y)*.5f;
                foreach(var h in hits){
                    int slot=(int)Math.Round((h.X-start)/spacing);
                    if(slot<0||slot>=count)continue;
                    float dx=Math.Abs(h.X-(start+slot*spacing)), dy=Math.Abs(h.Y-y);
                    if(dx>spacing*.18f || dy>tolerance)continue;
                    double error=dx/spacing+dy/tolerance*.15+(h.Exact?0:.5);
                    if(error<distances[slot]){slots[slot]=h;distances[slot]=error;}
                }
                var matched=slots.Where(h=>h!=null).ToArray();
                if(matched.Length<Math.Max(2,bestCount) || matched.Count(h=>h.Exact)<(matched.Length==2?2:1)
                    || matched.Select(h=>h.Augment).Distinct().Count()!=matched.Length)continue;
                double fit=Math.Abs(mid-size.Width*.5f)/spacing+
                    Math.Abs(spacing-GuessSpacing(size,count))/GuessSpacing(size,count)*.32+
                    distances.Where(v=>v<double.MaxValue).Average();
                if(matched.Length>bestCount || fit<bestError){best=slots;bestError=fit;bestCount=matched.Length;}
            }
        }
        return best;
    }
    void ClearTitles() {
        Array.Clear(savedHits,0,savedHits.Length);
        Array.Clear(savedPixels,0,savedPixels.Length);
    }
    float SlotX(int slot){return center+(slot-(columns-1)*.5f)*step;}
    Task<Hit> ReadSlot(Bitmap frame,int slot,bool contrast=false,bool wide=false,bool recovery=false) {
        float y=titleY;
        if(!wide && layoutSize==frame.Size && savedHits[slot]!=null && Math.Abs(savedHits[slot].Y-y)<frame.Height*.09)
            y=savedHits[slot].Y;
        return ReadAt(frame,slot,SlotX(slot),y,step,titleHeight,contrast,wide,recovery);
    }
    async Task<Hit> ReadAt(Bitmap frame,int slot,float x,float y,float spacing,float height,bool contrast=false,bool wide=false,bool recovery=false) {
        float vertical=wide?Math.Max(height*2.3f,frame.Height*.085f):height*1.35f;
        var region=Rectangle.Intersect(new Rectangle(Point.Empty,frame.Size),Rectangle.Round(
            new RectangleF(x-spacing*.49f,y-vertical,spacing*.98f,vertical*2)));
        if(region.Width<5||region.Height<5)return null;
        float zoom=recovery?1f:Math.Max(.8f,Math.Min(3,(contrast?23:34)/height));
        using(var sample=new Bitmap((int)(region.Width*zoom),(int)(region.Height*zoom),PixelFormat.Format32bppArgb)){
            using(var g=Graphics.FromImage(sample)){
                g.InterpolationMode=System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                if(contrast){
                    // A second rendering helps with glow and text anti-aliasing on animated cards.
                    var matrix=new ColorMatrix();
                    matrix.Matrix00=matrix.Matrix11=matrix.Matrix22=2;
                    matrix.Matrix40=matrix.Matrix41=matrix.Matrix42=-.42f;
                    using(var attrs=new ImageAttributes()){
                        attrs.SetColorMatrix(matrix);
                        g.DrawImage(frame,new Rectangle(Point.Empty,sample.Size),region.X,region.Y,region.Width,region.Height,GraphicsUnit.Pixel,attrs);
                    }
                } else g.DrawImage(frame,new Rectangle(Point.Empty,sample.Size),region,GraphicsUnit.Pixel);
            }
            var hits=await Scan(sample,recovery);
            var hit=hits.Where(h=>Math.Abs(h.X-sample.Width*.5)<sample.Width*.24)
                .OrderBy(h=>!h.Exact).ThenBy(h=>Math.Abs(h.Y-sample.Height*.5)).FirstOrDefault();
            if(hit==null)return null;
            var box=hit.Box;
            hit.Box=new RectangleF(region.Left+box.Left/zoom,region.Top+box.Top/zoom,box.Width/zoom,box.Height/zoom);
            hit.Slot=slot;return hit;
        }
    }
    // The same two outside titles can bracket either one or two inner cards.
    // Change the layout only if OCR confirms a third distinct title at the alternative position.
    async Task<Hit[]> CheckOtherLayout(Bitmap frame,List<Hit> pair) {
        int alternative=columns==3?4:3;
        var slots=FitRow(pair,frame.Size,alternative,alternative);
        if(slots==null)return null;
        int a=Array.FindIndex(slots,h=>h!=null), b=Array.FindLastIndex(slots,h=>h!=null);
        float spacing=(slots[b].X-slots[a].X)/(b-a), y=pair.Average(h=>h.Y);
        float height=Math.Max(10,pair.Average(h=>h.Box.Height));
        for(int i=0;i<slots.Length;i++)if(slots[i]==null){
            float x=slots[a].X+(i-a)*spacing;
            var hit=await ReadAt(frame,i,x,y,spacing,height) ?? await ReadAt(frame,i,x,y,spacing,height,recovery:true);
            if(hit!=null && !pair.Any(h=>h.Augment==hit.Augment)){slots[i]=hit;return slots;}
        }
        return null;
    }
    List<Hit> UseRow(Hit[] slots){
        ClearTitles();columns=slots.Length;
        var found=new List<Hit>();
        for(int i=0;i<columns;i++)if(slots[i]!=null){slots[i].Slot=i;found.Add(slots[i]);}
        return found;
    }
    static byte[] TitlePixels(Bitmap frame, Rectangle region) {
        var pixels=new byte[region.Width*region.Height*4];
        var locked=frame.LockBits(region,ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
        try {
            int rowBytes=region.Width*4;
            for(int y=0;y<region.Height;y++)
                Marshal.Copy(IntPtr.Add(locked.Scan0,y*locked.Stride),pixels,y*rowBytes,rowBytes);
        } finally {frame.UnlockBits(locked);}
        return pixels;
    }
    static int Luma(byte[] pixels,int p){
        return (pixels[p]+2*pixels[p+1]+pixels[p+2])/4;
    }
    static bool Stroke(byte[] pixels,int p,int stride){
        int v=Luma(pixels,p);
        return v>120 && (v-Luma(pixels,p-8)>36 || v-Luma(pixels,p+8)>36 ||
            v-Luma(pixels,p-stride*2)>36 || v-Luma(pixels,p+stride*2)>36);
    }
    static bool SameTitle(byte[] oldPixels,byte[] current,Rectangle region){
        if(oldPixels.SequenceEqual(current))return true;
        // Glow can change the card background while leaving the lettering in place.
        int edges=0, changed=0, stride=region.Width*4;
        for(int y=2;y<region.Height-2;y++)for(int x=2;x<region.Width-2;x++){
            int p=y*stride+x*4;
            bool a=Stroke(oldPixels,p,stride), b=Stroke(current,p,stride);
            if(a||b) edges++;
            if(a!=b) changed++;
        }
        return edges>=70 && changed<=edges*.065;
    }
    async Task<List<Hit>> ScanSlots(Bitmap frame,bool reuse=false,bool wide=false) {
        var found=new List<Hit>();
        for(int i=0;i<columns;i++){
            bool unchanged=reuse && savedPixels[i]!=null && SameTitle(savedPixels[i],TitlePixels(frame,savedBounds[i]),savedBounds[i]);
            var hit=unchanged?savedHits[i]:await ReadSlot(frame,i,wide:wide);
            if(hit!=null)found.Add(hit);
        }
        if(found.Count<2 || found.Select(h=>h.Augment.name).Distinct().Count()!=found.Count ||
           found.Max(h=>h.Y)-found.Min(h=>h.Y)>Math.Max(titleHeight*1.5f,frame.Height*.095f))found.Clear();
        return found;
    }
    // Sample the shoulders of the frame, clear of the augment icon in the middle.
    static float FindCardTop(Bitmap frame,Hit hit,float spacing) {
        float expected=hit.Box.Top-spacing*.66f;
        int offset=Math.Max(2,(int)(spacing*.009f));
        int first=Math.Max(offset,(int)(expected-spacing*.05f));
        int last=Math.Min(frame.Height-offset-1,(int)(expected+spacing*.05f));
        float best=expected,bestScore=24;
        for(int y=first;y<=last;y+=offset){
            int votes=0,total=0;
            for(int j=-3;j<=3;j++){
                if(j==0)continue;
                float shoulder=Math.Sign(j)*(.24f+Math.Abs(j)*.032f)*spacing;
                int x=Math.Max(0,Math.Min(frame.Width-1,(int)(hit.X+shoulder)));
                Color above=frame.GetPixel(x,y-offset), below=frame.GetPixel(x,y+offset);
                int rise=(below.R-above.R+2*(below.G-above.G)+below.B-above.B)/4;
                if(rise>=22){votes++;total+=Math.Min(110,rise);}
            }
            float score=total/6f-Math.Abs(y-expected)/spacing*400;
            if(votes>=4 && score>bestScore){bestScore=score;best=y;}
        }
        return best;
    }
    public async Task<List<Hit>> Read(Bitmap frame) {
        if(layoutSize!=frame.Size){
            layoutSize=frame.Size;step=0;nextGuess=3;
            ClearTitles();
        }
        bool tracked=step>0;
        var found=tracked?await ScanSlots(frame,true):new List<Hit>();
        bool lostTitle=tracked && found.Count<savedHits.Count(h=>h!=null && h.Augment!=null);
        bool checkLayout=found.Count<2 || (found.Count<columns && (lostTitle || DateTime.UtcNow>=nextLayoutCheck));
        if(checkLayout){
            var slots=FitRow(await Scan(frame),frame.Size);
            nextLayoutCheck=DateTime.UtcNow.AddSeconds(1);
            if(slots!=null && slots.Count(h=>h!=null)>=Math.Max(2,found.Count))found=UseRow(slots);
        }
        if(found.Count<2 && !tracked) {
            // Re-enter an already open card screen, even during a reroll animation.
            columns=nextGuess;nextGuess=columns==3?4:3;
            center=frame.Width*.5f;step=GuessSpacing(frame.Size,columns);
            titleY=frame.Height*.41f;titleHeight=Math.Max(12,frame.Height*.026f);
            found=await ScanSlots(frame,wide:true);
        }
        if(found.Count<2){step=0;ClearTitles();return found;}
        if(checkLayout && found.Count==2){
            var other=await CheckOtherLayout(frame,found);
            if(other!=null)found=UseRow(other);
        }
        found=found.OrderBy(h=>h.Slot).ToList();
        var first=found.First();var last=found.Last();
        step=(last.X-first.X)/(last.Slot-first.Slot);
        center=first.X+((columns-1)*.5f-first.Slot)*step;
        var orderedY=found.Select(h=>h.Y).OrderBy(y=>y).ToArray();
        titleY=(orderedY[(orderedY.Length-1)/2]+orderedY[orderedY.Length/2])*.5f;
        titleHeight=Math.Max(10,found.Average(h=>h.Box.Height));
        for(int i=0;i<columns;i++)if(!found.Any(h=>h.Slot==i)){
            var recovered=await ReadSlot(frame,i) ?? await ReadSlot(frame,i,true) ?? await ReadSlot(frame,i,recovery:true) ??
                await ReadSlot(frame,i,false,true) ?? await ReadSlot(frame,i,true,true);
            if(recovered!=null && !found.Any(h=>h.Augment==recovered.Augment))found.Add(recovered);
            else found.Add(new Hit{Slot=i, Box=new RectangleF(SlotX(i),titleY-titleHeight/2,0,titleHeight)});
        }
        foreach(var h in found) {
            int i=h.Slot;
            h.CardTop=FindCardTop(frame,h,step);
            if(object.ReferenceEquals(savedHits[i],h))continue;
            savedHits[i]=h; savedPixels[i]=null;
            if(h.Augment==null)continue;
            // Compare the full width where a replacement title can appear, including longer names.
            var area=Rectangle.Intersect(new Rectangle(Point.Empty,frame.Size),Rectangle.Ceiling(
                new RectangleF(SlotX(i)-step*.46f,h.Box.Top-2,step*.92f,h.Box.Height+4)));
            if(area.Width>0 && area.Height>0){savedBounds[i]=area;savedPixels[i]=TitlePixels(frame,area);}
        }
        return found.OrderBy(h=>h.Slot).ToList();
    }
}

static class Native {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out Rect rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref Point point);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
    public static Rectangle GameArea(IntPtr handle) {
        if(handle==IntPtr.Zero) return Rectangle.Empty;
        uint pid; GetWindowThreadProcessId(handle,out pid);
        try { using(var p=Process.GetProcessById((int)pid)) if(p.ProcessName!="League of Legends") return Rectangle.Empty; }
        catch(ArgumentException){return Rectangle.Empty;}
        Rect rect; Point pt=Point.Empty;
        if(!GetClientRect(handle,out rect)||!ClientToScreen(handle,ref pt)||rect.Right<640||rect.Bottom<400) return Rectangle.Empty;
        return new Rectangle(pt.X,pt.Y,rect.Right,rect.Bottom);
    }
}
class PassiveOverlay : Form {
    protected PassiveOverlay(){
        FormBorderStyle=FormBorderStyle.None;StartPosition=FormStartPosition.Manual;ShowInTaskbar=false;TopMost=true;
        AutoScaleMode=AutoScaleMode.None;DoubleBuffered=true;TransparencyKey=Color.Magenta;
    }
    protected override bool ShowWithoutActivation {get{return true;}}
    protected override CreateParams CreateParams {
        get{var p=base.CreateParams;p.ExStyle|=0x08000000|0x00080000|0x00000020|0x00000080;return p;}
    }
    protected override void WndProc(ref Message m) {
        if(m.Msg==0x84){m.Result=new IntPtr(-1);return;}base.WndProc(ref m);
    }
    protected void ShowOverlay() {
        if(!Visible)Show();
        Native.SetWindowPos(Handle,new IntPtr(-1),0,0,0,0,0x0001|0x0002|0x0010|0x0040);
        Invalidate();Update();
    }
}
sealed class BadgeOverlay : PassiveOverlay {
    Rectangle[] labels=new Rectangle[0];
    Augment[] cards=new Augment[0];
    string champion;
    int totalRanked;
    int unit;
    int widestRank;
    float rankBaselineOffset;
    bool compact;
    Font rankFont, contextFont, letterFont, tierFont;
    const TextFormatFlags TextFlags=TextFormatFlags.SingleLine|TextFormatFlags.NoPrefix|TextFormatFlags.NoPadding|TextFormatFlags.VerticalCenter;
    static readonly Color Night=Color.FromArgb(13,25,35), Steel=Color.FromArgb(32,55,69),
        Ink=Color.FromArgb(246,247,237), Muted=Color.FromArgb(190,207,212), Rim=Color.FromArgb(96,121,132);
    static readonly Dictionary<string,Color> Accents=new Dictionary<string,Color> {
        {"S",ColorTranslator.FromHtml("#F5CE77")},{"A",ColorTranslator.FromHtml("#72D8BF")},
        {"B",ColorTranslator.FromHtml("#8BBEF8")},{"C",ColorTranslator.FromHtml("#C2A5E6")},
        {"D",ColorTranslator.FromHtml("#E5A697")},{"E",ColorTranslator.FromHtml("#A4B2C2")}
    };
    public BadgeOverlay() {
        BackColor=Color.Magenta;
    }
    public void MaskOwnLabels(Graphics g,Rectangle clip) {
        if(!Visible)return;
        foreach(var rect in labels){var local=rect;local.Offset(-clip.X,-clip.Y);g.FillRectangle(Brushes.Black,local);}
    }
    static bool Ranked(Augment aug) {
        return aug!=null && aug.rank>0 && aug.tier!=null && Accents.ContainsKey(aug.tier);
    }
    string RankText(Augment aug){return "("+aug.rank+"위/"+totalRanked+"개)";}
    static Size Measure(string text,Font font) {
        return TextRenderer.MeasureText(text,font,Size.Empty,TextFlags);
    }
    void SetMetrics(int size,int count) {
        if(unit==size && count==totalRanked)return;
        if(unit!=size){
            DisposeFonts();
            unit=size;
            rankFont=new Font("Malgun Gothic",size*1.20f,FontStyle.Bold,GraphicsUnit.Pixel);
            contextFont=new Font("Malgun Gothic",Math.Max(11,size*.81f),FontStyle.Regular,GraphicsUnit.Pixel);
            tierFont=new Font("Malgun Gothic",Math.Max(10,size*.68f),FontStyle.Bold,GraphicsUnit.Pixel);
            letterFont=new Font("Georgia",size*1.54f,FontStyle.Bold,GraphicsUnit.Pixel);
            using(var family=new FontFamily(rankFont.Name)){
                rankBaselineOffset=rankFont.Size*family.GetCellAscent(rankFont.Style)/family.GetEmHeight(rankFont.Style)
                    -contextFont.Size*family.GetCellAscent(contextFont.Style)/family.GetEmHeight(contextFont.Style);
            }
        }
        totalRanked=count;
        using(var sample=new Bitmap(1,1))
        using(var g=Graphics.FromImage(sample))
        using(var format=StringFormat.GenericTypographic)
            widestRank=(int)Math.Ceiling(g.MeasureString("("+count+"위",rankFont,PointF.Empty,format).Width+
                g.MeasureString("/"+count+"개)",contextFont,PointF.Empty,format).Width)+2;
    }
    int CrestWidth {get{return unit*3;}}
    int Foot {get{return Math.Max(3,unit/4);}}
    int Gutter {get{return Math.Max(4,unit/2);}}
    public void Present(List<Hit> hits,string championName,int rankedCount,Rectangle clip,float scale,int gameHeight) {
        champion=championName;
        if(labels.Length!=hits.Count){labels=new Rectangle[hits.Count];cards=new Augment[hits.Count];}
        SetMetrics(Math.Max(12,Math.Min(24,(int)Math.Round(gameHeight*.0155))),rankedCount);
        var captions=new string[hits.Count];
        Rectangle all=Rectangle.Empty;
        float[] centers=hits.OrderBy(h=>h.Slot).Select(h=>clip.Left+h.X/scale).ToArray();
        float spacing=(centers[centers.Length-1]-centers[0])/(centers.Length-1);
        int maxWidth=Math.Max(1,(int)centers.Skip(1).Select((x,i)=>x-centers[i]).Min()-2*Gutter);
        int textWidth=Math.Max(widestRank,Measure(champion+" 기준",contextFont).Width);
        int fullWidth=CrestWidth+Foot+2*Gutter+textWidth;
        compact=maxWidth<CrestWidth+Foot+2*Gutter+widestRank;
        int infoHeight=Measure(champion,contextFont).Height+Measure("(1위",rankFont).Height+Gutter;
        int fullHeight=Math.Max(infoHeight,unit*3)+Foot+Gutter/2;
        foreach(var hit in hits) {
            int i=hit.Slot;
            var aug=cards[i]=hit.Augment;
            bool ranked=Ranked(aug);
            captions[i]=ranked?aug.tier+"티어 "+champion+" 기준 "+RankText(aug):aug==null?"이름 확인 중":champion+" 기준 미집계";
            int width=Math.Min(maxWidth,ranked?fullWidth:Measure(captions[i],contextFont).Width+4*Gutter);
            int height=ranked?fullHeight:Measure(captions[i],contextFont).Height+2*Gutter+Foot;
            int x=(int)(clip.Left+hit.X/scale-width/2);
            float top=hit.CardTop??(hit.Box.Top-spacing*scale*.66f);
            int y=(int)(clip.Top+top/scale)-height;
            // The screenshot crop starts below the game's top edge. The label may use that margin.
            int gameTop=clip.Top-gameHeight/10;
            x=Math.Max(clip.Left,Math.Min(x,clip.Right-width));y=Math.Max(gameTop+Foot,Math.Min(y,clip.Bottom-height));
            labels[i]=new Rectangle(x,y,width,height);
            all=all.IsEmpty?labels[i]:Rectangle.Union(all,labels[i]);
        }
        Bounds=all;
        Text=string.Join(" | ",captions);
        ShowOverlay();
    }
    static Color Blend(Color a,Color b,int percent) {
        return Color.FromArgb(a.R+(b.R-a.R)*percent/100,a.G+(b.G-a.G)*percent/100,a.B+(b.B-a.B)*percent/100);
    }
    void DrawFrame(Graphics g,Rectangle body,Color accent) {
        int l=body.Left,t=body.Top,r=body.Right-1,b=body.Bottom-1,m=(l+r)/2,cut=Foot+1;
        Point[] shape={new Point(l+cut,t),new Point(r-cut,t),new Point(r,t+cut),new Point(r,b-cut),
            new Point(r-cut,b),new Point(m+Foot,b),new Point(m,b+Foot),new Point(m-Foot,b),
            new Point(l+cut,b),new Point(l,b-cut),new Point(l,t+cut)};
        using(var fill=new LinearGradientBrush(new Rectangle(l,t,body.Width,body.Height+Foot),Steel,Night,LinearGradientMode.Vertical))
        using(var edge=new Pen(Blend(Rim,accent,28))){
            g.FillPolygon(fill,shape);
            g.DrawPolygon(edge,shape);
        }
    }
    void DrawCrest(Graphics g,Rectangle box,string tier,Color accent) {
        // Cut facets inside an opaque seat so the transparency key stays crisp at every scale.
        int l=box.Left,r=box.Right-1,t=box.Top,b=box.Bottom-1,m=(l+r)/2;
        int bevel=Math.Max(3,box.Width/5),side=t+box.Height/5,heel=b-box.Height/4;
        Point[] shape={new Point(m,t),new Point(r-bevel,t+2),new Point(r,side),new Point(r,heel),
            new Point(m,b),new Point(l,heel),new Point(l,side),new Point(l+bevel,t+2)};
        Rectangle well=Rectangle.Inflate(box,-Math.Max(2,unit/5),-Math.Max(2,unit/5));
        int wl=well.Left,wr=well.Right-1,wt=well.Top,wb=well.Bottom-1;
        Point[] inner={new Point(m,wt),new Point(wr-bevel/2,wt+2),new Point(wr,side+1),new Point(wr,heel-1),
            new Point(m,wb),new Point(wl,heel-1),new Point(wl,side+1),new Point(wl+bevel/2,wt+2)};
        using(var metal=new LinearGradientBrush(box,Blend(accent,Color.White,34),Blend(accent,Night,62),45f))
        using(var enamel=new LinearGradientBrush(well,Blend(Night,accent,30),Blend(Night,accent,9),LinearGradientMode.Vertical))
        using(var facet=new SolidBrush(accent))
        using(var reflection=new SolidBrush(Blend(Night,accent,40)))
        using(var shade=new SolidBrush(Blend(Night,accent,13)))
        using(var glint=new Pen(Blend(accent,Color.White,48))){
            g.FillPolygon(metal,shape);
            g.FillPolygon(facet,new[]{shape[5],shape[4],inner[4],inner[5]});
            g.FillPolygon(enamel,inner);
            g.FillPolygon(reflection,new[]{inner[7],inner[0],new Point(wl+well.Width/5,wt+well.Height/3),inner[6]});
            g.FillPolygon(shade,new[]{inner[2],inner[3],inner[4],new Point(wr-well.Width/5,heel-2)});
            g.DrawLines(glint,new[]{shape[6],shape[7],shape[0],shape[1]});
        }
        int tierHeight=Measure("티어",tierFont).Height;
        int divider=well.Bottom-tierHeight-Foot-2;
        TextRenderer.DrawText(g,tier,letterFont,new Rectangle(wl,wt,well.Width,divider-wt+2),accent,TextFlags|TextFormatFlags.HorizontalCenter);
        TextRenderer.DrawText(g,"티어",tierFont,new Rectangle(wl,divider,well.Width,tierHeight),Ink,TextFlags|TextFormatFlags.HorizontalCenter);
    }
    void DrawRank(Graphics g,Augment aug,Rectangle area) {
        string first="("+aug.rank+"위", rest="/"+totalRanked+"개)";
        using(var format=StringFormat.GenericTypographic)
        using(var ink=new SolidBrush(Ink))
        using(var muted=new SolidBrush(Muted)){
            float lead=g.MeasureString(first,rankFont,PointF.Empty,format).Width;
            float width=lead+g.MeasureString(rest,contextFont,PointF.Empty,format).Width;
            if(width>area.Width) {
                TextRenderer.DrawText(g,RankText(aug),contextFont,area,Ink,TextFlags|TextFormatFlags.HorizontalCenter);
                return;
            }
            float x=compact?area.Left+(area.Width-width)/2:area.Left;
            float y=area.Top+(area.Height-rankFont.GetHeight(g))/2;
            g.DrawString(first,rankFont,ink,new PointF(x,y),format);
            g.DrawString(rest,contextFont,muted,new PointF(x+lead,y+rankBaselineOffset),format);
        }
    }
    void PaintLabel(Graphics g,Rectangle box,Augment aug) {
        box.Height-=Foot;
        Color accent=Ranked(aug)?Accents[aug.tier]:Rim;
        DrawFrame(g,box,accent);
        if(!Ranked(aug)){
            TextRenderer.DrawText(g,aug==null?"이름 확인 중":champion+" 기준 미집계",contextFont,box,Muted,
                TextFlags|TextFormatFlags.HorizontalCenter|TextFormatFlags.EndEllipsis);
            return;
        }
        Rectangle face=Rectangle.Inflate(box,-Gutter,-Math.Max(2,Gutter/2));
        int splitY=face.Top+(face.Height-Measure("(1위",rankFont).Height)/2+Measure(champion,contextFont).Height/2;
        Rectangle name,rank;
        if(compact){
            int tab=Measure(aug.tier+"티어",tierFont).Width+Gutter;
            var grade=new Rectangle(face.X,face.Y,tab,splitY-face.Top);
            TextRenderer.DrawText(g,aug.tier+"티어",tierFont,grade,accent,TextFlags);
            name=new Rectangle(grade.Right+2,face.Top,Math.Max(1,face.Right-grade.Right-2),grade.Height);
            rank=Rectangle.FromLTRB(face.Left,splitY,face.Right,face.Bottom);
        } else {
            var crest=new Rectangle(box.X+Foot,box.Y+2,CrestWidth,box.Height-4);
            DrawCrest(g,crest,aug.tier,accent);
            int start=crest.Right+Gutter;
            name=Rectangle.FromLTRB(start,face.Top,face.Right,splitY);
            rank=Rectangle.FromLTRB(start,splitY,face.Right,face.Bottom);
        }
        string context=champion+" 기준";
        if(Measure(context,contextFont).Width>name.Width)context=champion;
        TextRenderer.DrawText(g,context,contextFont,name,Muted,TextFlags|TextFormatFlags.EndEllipsis);
        DrawRank(g,aug,rank);
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        if(rankFont==null)return;
        e.Graphics.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        for(int i=0;i<labels.Length;i++){
            if(labels[i].IsEmpty)continue;
            var box=labels[i];box.Offset(-Left,-Top);
            PaintLabel(e.Graphics,box,cards[i]);
        }
    }
    void DisposeFonts() {
        if(rankFont==null)return;
        rankFont.Dispose();contextFont.Dispose();letterFont.Dispose();tierFont.Dispose();
        rankFont=null;
    }
    protected override void Dispose(bool disposing) {
        if(disposing)DisposeFonts();
        base.Dispose(disposing);
    }
}

sealed class Worker : ApplicationContext {
    readonly Timer timer=new Timer();
    readonly BadgeOverlay overlay=new BadgeOverlay();
    readonly ShopOverlay shop=new ShopOverlay();
    readonly ShopReader shopReader;
    readonly OcrEngine engine;
    // A board-launched overlay waits between games and closes with its local server.
    readonly Process boardServer;
    CardReader reader;
    string championName,session;
    Bitmap capture,small;
    int totalRanked;
    DateTime nextRead, nextData, nextInventory, nextShopCheck, shopGrace, lastGame=DateTime.UtcNow;
    bool busy, cardsVisible; string signature="";
    public Worker(OcrEngine engine,Process boardServer) {
        this.boardServer=boardServer;
        this.engine=engine;shopReader=new ShopReader(engine);timer.Interval=140;timer.Tick+=Tick;timer.Start();
    }
    void HideAll(){cardsVisible=false;if(overlay.Visible)overlay.Hide();if(shop.Visible)shop.Hide();}
    static async Task<CardData> Load(string resource) {
        var r=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:41739/api/overlay/"+resource);
        r.Proxy=null;r.Timeout=4500;
        using(var res=await r.GetResponseAsync())
        using(var stream=new System.IO.StreamReader(res.GetResponseStream(),Encoding.UTF8))
            return new JavaScriptSerializer().Deserialize<CardData>(await stream.ReadToEndAsync());
    }
    static void SizeBuffer(ref Bitmap bitmap,Size size) {
        if(bitmap!=null && bitmap.Size==size)return;
        if(bitmap!=null)bitmap.Dispose();
        bitmap=new Bitmap(size.Width,size.Height,PixelFormat.Format32bppArgb);
    }
    async void Tick(object sender,EventArgs e) {
        if(boardServer!=null && boardServer.HasExited){ExitThread();return;}
        IntPtr hwnd=Native.GetForegroundWindow();
        Rectangle game=Native.GameArea(hwnd);
        if(game.IsEmpty) {
            HideAll();timer.Interval=1000;
            if(boardServer==null && DateTime.UtcNow-lastGame>TimeSpan.FromMinutes(2))ExitThread();
            return;
        }
        timer.Interval=140;
        lastGame=DateTime.UtcNow;
        if(busy||lastGame<nextRead) return;
        busy=true;
        try {
            bool full=lastGame>=nextData;
            if(full || (shop.Visible && lastGame>=nextInventory)) {
                CardData data=await Load(full?"cards":"shop");
                nextInventory=DateTime.UtcNow.AddSeconds(1);
                if(full)nextData=DateTime.UtcNow.AddSeconds(shop.Visible?9:3);
                if(data==null||!data.active || (!full&&(data.session!=session||data.champion!=championName))){
                    reader=null;signature="";HideAll();
                    if(!full)nextData=DateTime.MinValue;
                    return;
                }
                session=data.session;
                championName=data.champion;
                shop.SetBuild(data);
                if(full){
                    string key=data.session+"|"+data.champion+"|"+string.Join(",",data.rows.Select(a=>a.name+a.tier+a.rank));
                    if(key!=signature){
                        reader=new CardReader(engine,data.rows);
                        totalRanked=data.rows.Count(a=>a.rank>0);
                        signature=key;HideAll();
                    }
                }
            }
            if(reader==null||Native.GetForegroundWindow()!=hwnd){HideAll();return;}
            Rectangle known;
            if(shop.HasBuild && shopReader.Probe(game,out known)){
                if(!known.IsEmpty){
                    if(Native.GetForegroundWindow()!=hwnd||Native.GameArea(hwnd)!=game){HideAll();return;}
                    cardsVisible=false;if(overlay.Visible)overlay.Hide();
                    shop.Present(known,game);return;
                }
                if(shop.Visible){
                    shop.Hide();shopReader.Closed();
                    shopGrace=DateTime.UtcNow.AddMilliseconds(650);
                }
                if(DateTime.UtcNow<shopGrace)return;
            }
            Rectangle clip=new Rectangle(game.X,game.Y+game.Height/10,game.Width,game.Height*75/100);
            float scale=Math.Min(1f,2600f/Math.Max(clip.Width,clip.Height));
            SizeBuffer(ref capture,game.Size);
            using(var g=Graphics.FromImage(capture)){
                g.CopyFromScreen(game.Location,Point.Empty,game.Size);
                overlay.MaskOwnLabels(g,game);
                if(shop.Visible){var rect=shop.Bounds;rect.Offset(-game.X,-game.Y);g.FillRectangle(Brushes.Black,rect);}
            }
            if(shop.HasBuild && (shop.Visible||DateTime.UtcNow>=nextShopCheck)){
                var bounds=await shopReader.Locate(capture);
                if(Native.GetForegroundWindow()!=hwnd||Native.GameArea(hwnd)!=game){HideAll();return;}
                nextShopCheck=DateTime.UtcNow.AddMilliseconds(450);
                if(!bounds.IsEmpty){
                    cardsVisible=false;if(overlay.Visible)overlay.Hide();
                    shop.Present(bounds,game);return;
                }
                if(shop.Visible)shop.Hide();
            }
            SizeBuffer(ref small,new Size((int)(clip.Width*scale),(int)(clip.Height*scale)));
            var local=clip;local.Offset(-game.X,-game.Y);
            using(var g=Graphics.FromImage(small))g.DrawImage(capture,new Rectangle(Point.Empty,small.Size),local,GraphicsUnit.Pixel);
            var hits=await reader.Read(small);
            if(hits.Count<3 || Native.GetForegroundWindow()!=hwnd || Native.GameArea(hwnd)!=game){HideAll();return;}
            overlay.Present(hits,championName,totalRanked,clip,scale,game.Height);
            cardsVisible=true;
        } catch { HideAll();nextData=DateTime.MinValue; }
        finally {busy=false;nextRead=DateTime.UtcNow.AddMilliseconds(shop.Visible||cardsVisible||DateTime.UtcNow<shopGrace?140:550);}
    }
    protected override void ExitThreadCore(){
        timer.Stop();overlay.Dispose();shop.Dispose();shopReader.Dispose();
        if(capture!=null)capture.Dispose();if(small!=null)small.Dispose();
        base.ExitThreadCore();
    }
}
static class Program {
    [STAThread] static int Main(string[] args) {
        try {Native.SetProcessDpiAwarenessContext(new IntPtr(-4));}catch(EntryPointNotFoundException){Native.SetProcessDPIAware();}
        Application.EnableVisualStyles();
        var engine=OcrEngine.TryCreateFromLanguage(new Language("ko"));
        if(engine==null) return 12;
        Process server=null;
        int pid;
        if(args.Length==2 && args[0]=="--server-pid" && int.TryParse(args[1],out pid)){
            try {server=Process.GetProcessById(pid);}catch(ArgumentException){return 0;}
        }
        using(server)Application.Run(new Worker(engine,server));
        return 0;
    }
}

