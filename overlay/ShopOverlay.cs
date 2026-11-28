using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Windows.Media.Ocr;

public class BuildItem {
    public string name {get;set;}
    public string image {get;set;}
    public bool? owned {get;set;}
    public double? rate {get;set;}
}

sealed class ShopReader : IDisposable {
    readonly OcrEngine engine;
    Rectangle previous, strip;
    Size frameSize;
    Bitmap probe;
    bool wasOpen;
    DateTime nextFull,nextEdges;
    struct Stroke { public Point ink,paper;public int contrast; }
    Stroke[] first,second;
    public ShopReader(OcrEngine engine){this.engine=engine;}
    // Positions in units of the distance between two tabs, measured from the All Items tab.
    static readonly Dictionary<string,float> Tabs=new Dictionary<string,float>{
        {"추천",-1},{"모든아이템",0},{"아이템세트",1},{"상위아이템",1.86f}
    };
    static RectangleF Bounds(OcrWord w){
        var b=w.BoundingRect;return new RectangleF((float)b.X,(float)b.Y,(float)b.Width,(float)b.Height);
    }
    static Rectangle HeaderGeometry(OcrResult result,out RectangleF firstTab,out RectangleF secondTab) {
        firstTab=secondTab=RectangleF.Empty;
        var anchors=new List<KeyValuePair<float,RectangleF>>();
        foreach(var line in result.Lines){
            var words=line.Words;
            for(int i=0;i<words.Count;i++){
                string text="";var box=Bounds(words[i]);
                for(int j=i;j<Math.Min(i+4,words.Count);j++){
                    var other=Bounds(words[j]);
                    if(j>i && (other.Left-box.Right>box.Height*1.7 || other.Left<box.Left))break;
                    text+=new string(words[j].Text.Where(char.IsLetterOrDigit).ToArray());
                    box=RectangleF.Union(box,other);
                    float position;
                    if(Tabs.TryGetValue(text,out position))anchors.Add(new KeyValuePair<float,RectangleF>(position,box));
                }
            }
        }
        Rectangle best=Rectangle.Empty;int bestCount=1;
        foreach(var a in anchors)foreach(var b in anchors){
            if(b.Key<=a.Key || (a.Key==-1 && b.Key>1))continue;
            float height=Math.Max(a.Value.Height,b.Value.Height);
            if(Math.Abs(a.Value.Top-b.Value.Top)>height*.85f)continue;
            float ax=a.Value.Left+a.Value.Width/2, bx=b.Value.Left+b.Value.Width/2;
            float unit=(bx-ax)/(b.Key-a.Key);
            if(unit<height*6 || unit>height*22)continue;
            float center=ax-a.Key*unit;
            int count=anchors.Where(p=>Math.Abs(p.Value.Top-a.Value.Top)<height &&
                Math.Abs(p.Value.Left+p.Value.Width/2-center-p.Key*unit)<unit*.18f).Select(p=>p.Key).Distinct().Count();
            if(count<=bestCount)continue;
            float top=Math.Min(a.Value.Top,b.Value.Top)-unit*.082f;
            best=Rectangle.Round(new RectangleF(center-1.53f*unit,top,5.05f*unit,3.61f*unit));
            firstTab=a.Value;secondTab=b.Value;
            bestCount=count;
        }
        return best;
    }
    // Find long gold frame edges first, so normal gameplay rarely needs an extra full-screen OCR pass.
    static List<Rectangle> Edges(Bitmap frame) {
        var found=new List<Rectangle>();
        int dx=Math.Max(4,frame.Width/230),dy=frame.Height>1080?2:1;
        int minLength=Math.Max(130,Math.Min(frame.Width,frame.Height)/3);
        var data=frame.LockBits(new Rectangle(Point.Empty,frame.Size),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
        try{
            for(int y=0;y<frame.Height-12 && found.Count<5;y+=dy){
                var row=IntPtr.Add(data.Scan0,y*data.Stride);
                int start=-1,baseRed=0;
                for(int x=0;x<frame.Width+dx;x+=dx){
                    int p=x<frame.Width?Marshal.ReadInt32(row,x*4):0;
                    int red=(p>>16)&255, green=(p>>8)&255, blue=p&255;
                    bool gold=red>50 && red>green+4 && green>blue+6 && red-blue>24;
                    if(start>=0 && (!gold || Math.Abs(red-baseRed)>40)){
                        int length=x-start;
                        if(length>=minLength && !found.Any(r=>Math.Abs(y-r.Top)<10 && Math.Abs(start-r.X)<dx*3)){
                            int navy=0,offset=Math.Max(4,length/90);
                            var inside=IntPtr.Add(data.Scan0,Math.Min(y+offset,frame.Height-1)*data.Stride);
                            for(int k=1;k<=7;k++){
                                int color=Marshal.ReadInt32(inside,Math.Min(frame.Width-1,start+k*length/8)*4);
                                int r=(color>>16)&255,b=color&255;
                                if(r<62 && b>r+3 && b<140)navy++;
                            }
                            if(navy>=5)found.Add(new Rectangle(start,y,length,Math.Max(30,length/9)));
                        }
                        start=-1;
                    }
                    if(gold && start<0){start=x;baseRed=red;}
                }
            }
        }finally{frame.UnlockBits(data);}
        return found;
    }
    static int Luma(Color c){return (c.R+2*c.G+c.B)/4;}
    static Stroke[] Learn(Bitmap frame,Rectangle area){
        area.Intersect(new Rectangle(Point.Empty,frame.Size));
        var marks=new List<Stroke>();
        int delta=Math.Max(1,area.Height/8);
        for(int y=area.Top;y<area.Bottom;y+=2)for(int x=area.Left+delta;x<area.Right-delta;x+=2){
            int ink=Luma(frame.GetPixel(x,y));
            if(ink<95)continue;
            int left=Luma(frame.GetPixel(x-delta,y)),right=Luma(frame.GetPixel(x+delta,y));
            int difference=ink-Math.Min(left,right);
            if(difference>=45)marks.Add(new Stroke{ink=new Point(x,y),paper=new Point(left<right?x-delta:x+delta,y),contrast=Math.Max(20,difference/3)});
        }
        int count=Math.Min(32,marks.Count);
        var spread=new Stroke[count];
        for(int i=0;i<count;i++)spread[i]=marks[i*marks.Count/count];
        return spread;
    }
    static bool Matches(Bitmap bitmap,Point origin,Stroke[] marks) {
        if(marks==null||marks.Length<6)return false;
        int matches=0;
        foreach(var mark in marks){
            int ink=Luma(bitmap.GetPixel(mark.ink.X-origin.X,mark.ink.Y-origin.Y));
            int paper=Luma(bitmap.GetPixel(mark.paper.X-origin.X,mark.paper.Y-origin.Y));
            if(ink-paper>=mark.contrast)matches++;
        }
        return matches*3>=marks.Length*2;
    }
    bool Known(Bitmap bitmap,Point origin){return Matches(bitmap,origin,first)&&Matches(bitmap,origin,second);}
    bool HasStrokes {get{return first!=null && first.Length>=6 && second!=null && second.Length>=6;}}
    public bool Probe(Rectangle game,out Rectangle bounds) {
        bounds=Rectangle.Empty;
        if(game.Size!=frameSize||strip.IsEmpty||!HasStrokes)return false;
        if(probe==null||probe.Size!=strip.Size){
            if(probe!=null)probe.Dispose();
            probe=new Bitmap(strip.Width,strip.Height,PixelFormat.Format32bppArgb);
        }
        using(var g=Graphics.FromImage(probe))g.CopyFromScreen(game.Left+strip.X,game.Top+strip.Y,0,0,strip.Size);
        if(Known(probe,strip.Location)){bounds=previous;wasOpen=true;}
        return true;
    }
    public void Closed(){wasOpen=false;nextEdges=DateTime.MinValue;}
    public void Dispose(){if(probe!=null)probe.Dispose();}
    static Rectangle Map(RectangleF box,Rectangle region,float scale){
        return Rectangle.Round(new RectangleF(region.X+box.X/scale,region.Y+box.Y/scale,box.Width/scale,box.Height/scale));
    }
    async Task<Rectangle> ReadRegion(Bitmap frame,Rectangle region,bool full=false) {
        region.Intersect(new Rectangle(Point.Empty,frame.Size));
        if(region.Width<80||region.Height<12)return Rectangle.Empty;
        float scale=Math.Min(full?1f:2f,(full?2100f:1240f)/region.Width);
        using(var sample=new Bitmap((int)(region.Width*scale),(int)(region.Height*scale),PixelFormat.Format32bppArgb)){
            using(var g=Graphics.FromImage(sample)){
                g.InterpolationMode=InterpolationMode.HighQualityBicubic;
                g.DrawImage(frame,new Rectangle(Point.Empty,sample.Size),region,GraphicsUnit.Pixel);
            }
            RectangleF a,b;
            var local=HeaderGeometry(await CardReader.Recognize(engine,sample),out a,out b);
            if(local.IsEmpty)return local;
            var left=Map(a,region,scale);var right=Map(b,region,scale);
            first=Learn(frame,left);second=Learn(frame,right);
            strip=Rectangle.Intersect(new Rectangle(Point.Empty,frame.Size),Rectangle.Union(left,right));
            return Map(local,region,scale);
        }
    }
    public async Task<Rectangle> Locate(Bitmap frame){
        if(frameSize!=frame.Size){
            frameSize=frame.Size;strip=previous=Rectangle.Empty;first=second=null;
            wasOpen=false;nextFull=nextEdges=DateTime.MinValue;
        }
        if(Known(frame,Point.Empty)){wasOpen=true;return previous;}
        if(wasOpen && HasStrokes){Closed();return Rectangle.Empty;}
        if(wasOpen && !previous.IsEmpty){
            var header=previous;header.Height=Math.Max(34,header.Width/9);
            var current=await ReadRegion(frame,Rectangle.Inflate(header,header.Width/18,header.Height/3));
            if(!current.IsEmpty)return previous=current;
            Closed();return Rectangle.Empty;
        }
        if(DateTime.UtcNow<nextEdges)return Rectangle.Empty;
        nextEdges=DateTime.UtcNow.AddMilliseconds(500);
        foreach(var edge in Edges(frame)){
            var header=Rectangle.Inflate(edge,edge.Width/20,6);
            var box=await ReadRegion(frame,header);
            if(box.IsEmpty)continue;
            if(Math.Abs(box.Left-edge.Left)<box.Width*.04 && Math.Abs(box.Right-edge.Right)<box.Width*.04)
                box=new Rectangle(edge.Left,edge.Top,edge.Width,box.Height);
            wasOpen=true;
            return previous=box;
        }
        if(DateTime.UtcNow<nextFull)return Rectangle.Empty;
        nextFull=DateTime.UtcNow.AddSeconds(3);
        var full=await ReadRegion(frame,new Rectangle(Point.Empty,frame.Size),true);
        if(!full.IsEmpty){wasOpen=true;previous=full;}
        return full;
    }
}

sealed class ShopOverlay : PassiveOverlay {
    const int CoreCount=3;
    BuildItem[] items=new BuildItem[0];
    Bitmap[] icons=new Bitmap[0];
    string champion="",key="";
    DateTime retryIcons;
    bool loadingIcons, horizontal;
    int revision,unit,nextItem=-1;
    Rectangle lastShop,lastGame;
    Font titleFont,itemFont;
    static readonly Color Paper=Color.FromArgb(17,33,43),Light=Color.FromArgb(240,241,228),Gold=Color.FromArgb(238,205,133);
    static readonly Color Mint=Color.FromArgb(126,216,184),Muted=Color.FromArgb(169,188,191),NextBackground=Color.FromArgb(51,49,34);
    const TextFormatFlags Flags=TextFormatFlags.NoPadding|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix;
    public ShopOverlay(){BackColor=Paper;}
    public bool HasBuild {get{return items.Length>=CoreCount;}}
    int BootCount {get{return HasBuild?items.Length-CoreCount:0;}}
    public void SetBuild(string name,BuildItem[] build,BuildItem[] boots){
        var list=new BuildItem[0];
        if(build!=null && build.Length==CoreCount && build.All(i=>i!=null && !string.IsNullOrWhiteSpace(i.name))){
            list=boots==null?build:build.Concat(boots.Where(i=>i!=null && !string.IsNullOrWhiteSpace(i.name) &&
                i.rate.HasValue && i.rate>=0 && i.rate<=100).Take(2)).ToArray();
        }
        string next=name+"|"+string.Join("|",list.Select(i=>i.name+"|"+i.image));
        bool changed=next!=key || !list.Select(i=>i.owned).SequenceEqual(items.Select(i=>i.owned)) ||
            !list.Select(i=>i.rate).SequenceEqual(items.Select(i=>i.rate));
        if(next!=key){
            revision++;key=next;champion=name;Hide();ReleaseIcons();icons=new Bitmap[list.Length];
            retryIcons=DateTime.MinValue;loadingIcons=false;
        }
        if(changed){
            items=list;
            nextItem=HasBuild && build.All(i=>i.owned.HasValue)?Array.FindIndex(build,i=>i.owned==false):-1;
            Text=champion+" 픽률 1위 빌드 | "+string.Join(" | ",items.Select((i,n)=>i.name+
                (n>=CoreCount?" "+PickRate(i):"")+(i.owned==true?" ✓":n==nextItem?" (다음)":"")));
            if(Visible)Invalidate();
        }
        if(HasBuild && !loadingIcons && DateTime.UtcNow>=retryIcons && icons.Any(i=>i==null))LoadIcons(revision);
    }
    static async Task<Bitmap> FetchIcon(string source){
        if(string.IsNullOrEmpty(source))return null;
        try{
            using(var client=new WebClient()){
                client.Proxy=null;
                var bytes=await client.DownloadDataTaskAsync(new Uri("http://127.0.0.1:41739/image?url="+Uri.EscapeDataString(source)));
                using(var stream=new System.IO.MemoryStream(bytes))
                using(var bitmap=new Bitmap(stream))return new Bitmap(bitmap);
            }
        }catch(WebException){return null;}catch(ArgumentException){return null;}
    }
    async void LoadIcons(int version){
        loadingIcons=true;
        var loaded=await Task.WhenAll(items.Select(i=>FetchIcon(i.image)));
        if(version!=revision||IsDisposed){foreach(var b in loaded)if(b!=null)b.Dispose();return;}
        for(int i=0;i<loaded.Length;i++)if(loaded[i]!=null){if(icons[i]!=null)icons[i].Dispose();icons[i]=loaded[i];}
        loadingIcons=false;retryIcons=DateTime.UtcNow.AddMinutes(1);
        if(Visible)Invalidate();
    }
    void ReleaseIcons(){foreach(var b in icons)if(b!=null)b.Dispose();}
    static string PickRate(BuildItem item){return item.rate.Value.ToString("0.##",System.Globalization.CultureInfo.InvariantCulture)+"%";}
    public void Present(Rectangle shop,Rectangle game){
        if(!HasBuild){Hide();return;}
        if(Visible && shop==lastShop && game==lastGame)return;
        lastShop=shop;lastGame=game;
        Bounds=PanelBounds(shop,game);
        ShowOverlay();
    }
    Rectangle PanelBounds(Rectangle shop,Rectangle game){
        shop.Offset(game.Location);
        int size=Math.Max(11,Math.Min(18,(int)Math.Round(game.Height*.012)));
        if(unit!=size){
            if(itemFont!=null){titleFont.Dispose();itemFont.Dispose();}
            unit=size;titleFont=new Font("Malgun Gothic",unit,FontStyle.Bold,GraphicsUnit.Pixel);
            itemFont=new Font("Malgun Gothic",unit,FontStyle.Regular,GraphicsUnit.Pixel);
        }
        int gap=Math.Max(4,unit/2),row=unit*2+2;
        int width=Math.Max(12*unit,Math.Min(24*unit,items.Max(i=>TextRenderer.MeasureText(i.name,titleFont).Width+
            (i.rate.HasValue?8:7)*unit)));
        int height=unit*2+CoreCount*row+gap+(BootCount==0?0:gap+unit*2+BootCount*row);
        int x=shop.Right+gap,y=shop.Top+unit;
        horizontal=false;
        int left=shop.Left-(int)(shop.Width*.095)-gap;
        if(x+width>game.Right-gap){
            if(left-width>=game.Left+gap)x=left-width;
            else{
                int stripHeight=unit*2+row+gap+(BootCount==0?0:gap+row);
                int below=game.Bottom-shop.Bottom,above=shop.Top-game.Top;
                int rightRoom=game.Right-shop.Right-2*gap,leftRoom=left-game.Left-gap;
                if(Math.Max(above,below)<stripHeight+2*gap && Math.Max(rightRoom,leftRoom)>=10*unit){
                    width=Math.Min(width,Math.Max(rightRoom,leftRoom));
                    x=rightRoom>=leftRoom?shop.Right+gap:left-width;
                }else{
                    horizontal=true;height=stripHeight;width=Math.Min(game.Width-2*gap,width*CoreCount);
                    x=Math.Max(game.Left+gap,Math.Min(shop.Left,game.Right-width-gap));
                    y=below>=height+2*gap || above<height+2*gap?shop.Bottom+gap:shop.Top-height-gap;
                }
            }
        }
        y=Math.Max(game.Top+gap,Math.Min(y,game.Bottom-height-gap));
        return new Rectangle(x,y,width,height);
    }
    protected override void OnPaint(PaintEventArgs e){
        base.OnPaint(e);if(!HasBuild||unit==0)return;
        var g=e.Graphics;int pad=unit/2,row=unit*2+2,header=unit*2;
        using(var border=new Pen(Color.FromArgb(116,103,72)))g.DrawRectangle(border,0,0,Width-1,Height-1);
        bool finished=items.Take(CoreCount).All(i=>i.owned==true);
        TextRenderer.DrawText(g,champion+(finished?"  3코어 완성":"  픽률 1위 빌드"),titleFont,new Rectangle(pad+2,1,Width-2*pad-4,header),finished?Mint:Gold,Flags);
        int available=Width-2*pad,coreCell=horizontal?available/CoreCount:available;
        for(int i=0;i<CoreCount;i++)
            DrawItem(g,i,pad+(horizontal?coreCell*i:0),header+(horizontal?0:row*i),coreCell,row);
        if(BootCount==0)return;
        int divider=header+row*(horizontal?1:CoreCount)+pad/2;
        using(var line=new Pen(Color.FromArgb(68,87,93)))g.DrawLine(line,pad,divider,Width-pad-1,divider);
        int top=divider+pad/2+1;
        int labelWidth=horizontal?6*unit:available;
        TextRenderer.DrawText(g,"신발 선택률",titleFont,new Rectangle(pad+2,top,labelWidth,horizontal?row:header),Mint,Flags);
        int cell=horizontal?(available-labelWidth)/BootCount:available;
        for(int i=0;i<BootCount;i++)
            DrawItem(g,CoreCount+i,pad+(horizontal?labelWidth+cell*i:0),top+(horizontal?0:header+row*i),cell,row);
    }
    void DrawItem(Graphics g,int i,int x,int y,int cell,int row){
        int pad=unit/2,side=row-6;
        bool boot=i>=CoreCount, owned=items[i].owned==true, isNext=i==nextItem;
        if(isNext){
            using(var fill=new SolidBrush(NextBackground))g.FillRectangle(fill,x-2,y,cell+2,row);
            using(var stripe=new Pen(Gold,2))g.DrawLine(stripe,x-2,y+2,x-2,y+row-3);
        }
        if(owned){
            int cy=y+row/2;
            using(var pen=new Pen(Mint,Math.Max(2,unit/6)))g.DrawLines(pen,new[]{new Point(x,cy),new Point(x+unit/3,cy+unit/4),new Point(x+unit-2,cy-unit/3)});
        }else{
            int rank=boot?i-CoreCount+1:i+1;
            TextRenderer.DrawText(g,rank.ToString(),titleFont,new Rectangle(x,y,unit,row),isNext?Gold:Muted,Flags);
        }
        var icon=new Rectangle(x+unit+2,y+(row-side)/2,side,side);
        bool showIcon=icons[i]!=null && (!boot || cell>=13*unit);
        if(showIcon)g.DrawImage(icons[i],icon);
        int start=showIcon?icon.Right+pad:x+unit+2;
        string tag=boot?PickRate(items[i]):isNext && cell>=11*unit?"다음":"";
        int tagWidth=tag.Length==0?0:TextRenderer.MeasureText(tag,itemFont).Width+pad;
        TextRenderer.DrawText(g,items[i].name,isNext?titleFont:itemFont,new Rectangle(start,y,Math.Max(1,x+cell-start-tagWidth),row),owned?Muted:Light,Flags);
        if(tagWidth>0)TextRenderer.DrawText(g,tag,itemFont,new Rectangle(x+cell-tagWidth,y,tagWidth-pad,row),boot?Mint:Gold,
            TextFormatFlags.Right|TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine|TextFormatFlags.NoPadding);
    }
    protected override void Dispose(bool disposing){
        if(disposing){revision++;ReleaseIcons();if(itemFont!=null){itemFont.Dispose();titleFont.Dispose();}}
        base.Dispose(disposing);
    }
}
