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
    public int count {get;set;}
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

// Lists the champion's items beside the shop in one column, or in a strip above or below when the sides are too narrow.
sealed class ShopOverlay : PassiveOverlay {
    const int CoreCount=3,OtherLimit=5;
    // Core build, boots, other items and starting items, in that order. Icons share the indexes.
    BuildItem[] items=new BuildItem[0];
    Bitmap[] icons=new Bitmap[0];
    int boots,others,starters;
    double? coreRate,starterRate;
    string champion="",key="",state="";
    DateTime retryIcons;
    bool loadingIcons;
    bool strip;
    int revision,unit,shownOthers,nextItem=-1;
    Rectangle lastShop,lastGame;
    Font nameFont,titleFont,itemFont,markFont;
    static readonly Color Paper=Color.FromArgb(17,33,43),Depth=Color.FromArgb(9,20,28),Light=Color.FromArgb(240,241,228),Gold=Color.FromArgb(238,205,133);
    static readonly Color Bronze=Color.FromArgb(200,170,110),Frame=Color.FromArgb(104,90,60),Path=Color.FromArgb(74,92,99);
    static readonly Color Mint=Color.FromArgb(126,216,184),Muted=Color.FromArgb(160,180,184);
    const TextFormatFlags Flags=TextFormatFlags.NoPadding|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix;
    const TextFormatFlags RightFlags=TextFormatFlags.NoPadding|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter|TextFormatFlags.Right|TextFormatFlags.NoPrefix;
    const TextFormatFlags CenterFlags=TextFormatFlags.NoPadding|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter|TextFormatFlags.HorizontalCenter|TextFormatFlags.NoPrefix;
    public ShopOverlay(){BackColor=Paper;}
    public bool HasBuild {get{return items.Length>=CoreCount;}}
    bool Finished {get{return items.Take(CoreCount).All(i=>i.owned==true);}}
    int FirstOther {get{return CoreCount+boots;}}
    int FirstStarter {get{return CoreCount+boots+others;}}
    // Every row shares one axis: marker, icon, name, pick rate.
    int Edge {get{return unit;}}
    int Pad {get{return unit*3/4;}}
    int Band {get{return strip?Row+2:unit*5/2+2;}}
    int Head {get{return unit*2+6;}}
    int Row {get{return unit*2+4;}}
    int CoreRow {get{return unit*3+3;}}
    int Marker {get{return unit*3/2;}}
    int CoreIcon {get{return CoreRow-10;}}
    int NameLeft {get{return Marker+unit/2+CoreIcon+Pad;}}

    static BuildItem[] Listed(BuildItem[] list,int limit,bool rated){
        return list==null?new BuildItem[0]:list.Where(i=>i!=null && !string.IsNullOrWhiteSpace(i.name) &&
            (!rated || (i.rate.HasValue && i.rate>=0 && i.rate<=100))).Take(limit).ToArray();
    }
    public void SetBuild(CardData data){
        var core=Listed(data.items,CoreCount,false);
        var boot=new BuildItem[0];var other=boot;var start=boot;
        if(core.Length==CoreCount && data.items.Length==CoreCount){
            boot=Listed(data.boots,2,true);other=Listed(data.others,6,true);start=Listed(data.starter,4,false);
        }else core=boot;
        var list=core.Concat(boot).Concat(other).Concat(start).ToArray();
        string next=data.champion+"|"+boot.Length+"|"+other.Length+"|"+string.Join("|",list.Select(i=>i.name+"|"+i.image));
        string now=data.coreRate+"|"+data.starterRate+"|"+string.Join("|",list.Select(i=>i.owned+"|"+i.rate+"|"+i.count));
        if(next!=key){
            revision++;key=next;state="";champion=data.champion;Hide();ReleaseIcons();icons=new Bitmap[list.Length];
            boots=boot.Length;others=other.Length;starters=start.Length;
            retryIcons=DateTime.MinValue;loadingIcons=false;
        }
        if(now!=state){
            state=now;items=list;coreRate=data.coreRate;starterRate=data.starterRate;
            nextItem=HasBuild && core.All(i=>i.owned.HasValue)?Array.FindIndex(core,i=>i.owned==false):-1;
            Text=champion+" 추천 빌드 | "+string.Join(" | ",items.Select((i,n)=>i.name+(n>=CoreCount && i.rate.HasValue?" "+Percent(i.rate):"")+
                (i.owned==true?" ✓":n==nextItem?" (다음)":"")));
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
    static string Percent(double? rate){
        return rate.Value.ToString(rate<9.95?"0.0":"0",System.Globalization.CultureInfo.InvariantCulture)+"%";
    }
    public void Present(Rectangle shop,Rectangle game){
        if(!HasBuild){Hide();return;}
        if(Visible && shop==lastShop && game==lastGame)return;
        lastShop=shop;lastGame=game;
        Bounds=PanelBounds(shop,game);
        ShowOverlay();
    }
    static int Measure(string text,Font font){return TextRenderer.MeasureText(text,font,new Size(int.MaxValue,int.MaxValue),Flags&~TextFormatFlags.EndEllipsis).Width;}
    int StarterWidth {get{return starters==0?0:Measure("시작 아이템",titleFont)+Pad+starters*(Row-1)+(starterRate.HasValue?Pad+Measure(Percent(starterRate),titleFont):0);}}
    int ColumnWidth {get{
        int widest=Math.Max(16*unit,2*Edge+Measure(champion,nameFont)+2*Pad+Measure("추천 빌드",itemFont));
        for(int i=0;i<FirstOther+Math.Min(OtherLimit,others);i++)
            widest=Math.Max(widest,2*Edge+NameLeft+Measure(items[i].name,titleFont)+Pad+Measure(i<CoreCount?"다음":Percent(items[i].rate),titleFont));
        return Math.Min(24*unit,widest);
    }}
    int ColumnHeight(int otherRows){
        return Band+(starters>0?Head+Row+6:0)+(boots>0?Head+boots*Row:0)+Head+CoreCount*CoreRow+(otherRows>0?Head+otherRows*Row:0)+unit/2+2;
    }
    void SizeFonts(int size){
        if(unit==size)return;
        DisposeFonts();unit=size;
        nameFont=new Font("Malgun Gothic",unit*1.2f,FontStyle.Bold,GraphicsUnit.Pixel);
        titleFont=new Font("Malgun Gothic",unit,FontStyle.Bold,GraphicsUnit.Pixel);
        itemFont=new Font("Malgun Gothic",unit,FontStyle.Regular,GraphicsUnit.Pixel);
        markFont=new Font("Malgun Gothic",unit*.85f,FontStyle.Bold,GraphicsUnit.Pixel);
    }
    Rectangle PanelBounds(Rectangle shop,Rectangle game){
        shop.Offset(game.Location);
        SizeFonts(Math.Max(11,Math.Min(18,(int)Math.Round(game.Height*.012))));
        int gap=Math.Max(4,unit/2);
        // Consumables, boots and the inventory fold out on the shop's left, up to this share of its width.
        int left=shop.Left-(int)(shop.Width*.215)-gap;
        int rightRoom=game.Right-shop.Right-2*gap,leftRoom=left-game.Left-gap,side=Math.Max(rightRoom,leftRoom);
        int width=ColumnWidth;
        strip=false;
        if(width>side){
            strip=true;
            int full=(1+(boots>0?1:0)+(others>0?1:0))*Row+Band+Pad;
            int below=game.Bottom-shop.Bottom-2*gap,above=shop.Top-game.Top-2*gap,room=Math.Max(below,above);
            if(room<full && side>=10*unit){strip=false;width=side;}
            else{
                // Boots and other items drop out when even the strip does not fit.
                int height=Band+Pad+Math.Max(1,(Math.Min(full,room)-Band-Pad)/Row)*Row;
                width=Math.Min(game.Width-2*gap,66*unit);
                int top=below>=height || above<height?shop.Bottom+gap:shop.Top-height-gap;
                return new Rectangle(Math.Max(game.Left+gap,Math.Min(shop.Left,game.Right-width-gap)),
                    Math.Max(game.Top+gap,Math.Min(top,game.Bottom-height-gap)),width,height);
            }
        }
        shownOthers=Math.Min(OtherLimit,others);
        while(shownOthers>0 && ColumnHeight(shownOthers)>game.Height-2*gap)shownOthers--;
        int tall=ColumnHeight(shownOthers);
        return new Rectangle(width<=rightRoom?shop.Right+gap:left-width,
            Math.Max(game.Top+gap,Math.Min(shop.Top+unit,game.Bottom-tall-gap)),width,tall);
    }
    protected override void OnPaint(PaintEventArgs e){
        base.OnPaint(e);if(!HasBuild||unit==0)return;
        var g=e.Graphics;g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.PixelOffsetMode=PixelOffsetMode.Half;
        Fade(g,new Rectangle(0,0,Width,Height),Paper,Depth,LinearGradientMode.Vertical);
        using(var band=new SolidBrush(Depth))g.FillRectangle(band,0,0,Width,Band);
        int inner=Width-2*Edge;
        if(strip)PaintStrip(g,inner);else PaintColumn(g,inner);
        Fade(g,new Rectangle(0,Band,Width,1),Bronze,Frame,LinearGradientMode.Horizontal);
        g.PixelOffsetMode=PixelOffsetMode.None;
        using(var bright=new Pen(Bronze))using(var fall=new LinearGradientBrush(new Rectangle(0,-1,1,Height+2),Bronze,Frame,LinearGradientMode.Vertical))using(var sides=new Pen(fall)){
            g.DrawLine(sides,0,0,0,Height-1);g.DrawLine(sides,Width-1,0,Width-1,Height-1);g.DrawLine(bright,0,0,Width-1,0);
        }
        using(var floor=new Pen(Frame))g.DrawLine(floor,0,Height-1,Width-1,Height-1);
    }
    void PaintColumn(Graphics g,int inner){
        TextRenderer.DrawText(g,champion,nameFont,new Rectangle(Edge,0,inner,Band),Gold,Flags);
        if(inner>=Measure(champion,nameFont)+Pad+Measure("추천 빌드",itemFont))
            TextRenderer.DrawText(g,"추천 빌드",itemFont,new Rectangle(Edge,0,inner,Band),Muted,RightFlags);
        int y=Band;
        if(starters>0){
            DrawHead(g,"시작 아이템",starterRate,Bronze,y,inner);y+=Head;
            int icon=Row-2,indent=Marker+unit/2+(CoreIcon-icon)/2;
            DrawStarterIcons(g,Edge+indent,y,inner-indent,icon);y+=Row+6;
        }
        DrawHead(g,Finished?"코어 아이템 완성":"코어 아이템",coreRate,Finished?Mint:Bronze,y,inner);y+=Head;
        DrawPath(g,y);
        for(int i=0;i<CoreCount;i++,y+=CoreRow)DrawItem(g,i,i+1,Edge,y,inner,CoreRow);
        if(shownOthers>0){
            DrawHead(g,"다른 아이템",null,Bronze,y,inner);y+=Head;
            for(int i=0;i<shownOthers;i++,y+=Row)DrawItem(g,FirstOther+i,i+1,Edge,y,inner,Row);
        }
        if(boots==0)return;
        DrawHead(g,"신발",null,Bronze,y,inner);y+=Head;
        for(int i=0;i<boots;i++,y+=Row)DrawItem(g,CoreCount+i,i+1,Edge,y,inner,Row);
    }
    void PaintStrip(Graphics g,int inner){
        int starter=Math.Min(inner/2,StarterWidth),y=Band+Pad/2;
        TextRenderer.DrawText(g,champion,nameFont,new Rectangle(Edge,0,inner-starter-Pad,Band),Gold,Flags);
        if(starters>0){
            int x=Width-Edge-starter,label=Measure("시작 아이템",titleFont);
            TextRenderer.DrawText(g,"시작 아이템",titleFont,new Rectangle(x,0,label,Band),Bronze,Flags);
            DrawStarterIcons(g,x+label+Pad,(Band-Row+2)/2,starter-label-Pad,Row-2);
            if(starterRate.HasValue && starter==StarterWidth)TextRenderer.DrawText(g,Percent(starterRate),titleFont,new Rectangle(x,0,starter,Band),Light,RightFlags);
        }
        DrawCells(g,"코어 아이템",0,CoreCount,y,inner);y+=Row;
        if(others>0 && y+Row<=Height){DrawCells(g,"다른 아이템",FirstOther,Math.Min(CoreCount,others),y,inner);y+=Row;}
        if(boots>0 && y+Row<=Height)DrawCells(g,"신발",CoreCount,boots,y,inner);
    }
    static void Fade(Graphics g,Rectangle box,Color from,Color to,LinearGradientMode direction){
        // The brush repeats at its edges, so it starts a pixel outside the box.
        using(var brush=new LinearGradientBrush(Rectangle.Inflate(box,1,1),from,to,direction))g.FillRectangle(brush,box);
    }
    void DrawHead(Graphics g,string title,double? rate,Color color,int y,int width){
        var line=new Rectangle(Edge,y+Head-Row+2,width,Row-4);
        TextRenderer.DrawText(g,title,titleFont,line,color,Flags);
        int from=Edge+Measure(title,titleFont)+Pad,to=Edge+width;
        if(rate.HasValue){
            string text=Percent(rate);
            TextRenderer.DrawText(g,text,titleFont,line,Light,RightFlags);
            to-=Measure(text,titleFont)+Pad;
        }
        if(to-from>unit)Fade(g,new Rectangle(from,line.Top+line.Height/2,to-from,1),Color.FromArgb(120,Bronze),Color.FromArgb(24,Bronze),LinearGradientMode.Horizontal);
    }
    void DrawStarterIcons(Graphics g,int x,int y,int width,int side){
        for(int i=FirstStarter;i<items.Length && side<=width;i++,x+=side+unit/2,width-=side+unit/2){
            DrawIcon(g,i,x,y,side);
            if(items[i].count<2)continue;
            string count=items[i].count.ToString();
            int w=Math.Max(unit,Measure(count,markFont)+4);
            var badge=new Rectangle(x+side-w-1,y+side-unit-1,w,unit);
            using(var fill=new SolidBrush(Color.FromArgb(225,Depth)))g.FillRectangle(fill,badge);
            TextRenderer.DrawText(g,count,markFont,badge,Light,CenterFlags);
        }
    }
    // The line joins the core items in buying order and turns mint as they are bought.
    void DrawPath(Graphics g,int y){
        int x=Edge+Marker/2,half=CoreRow/2,round=Marker/2;
        for(int i=0;i<CoreCount-1;i++)
            using(var brush=new SolidBrush(items[i].owned==true?Mint:Path))
                g.FillRectangle(brush,x-1,y+CoreRow*i+half+round+2,2,CoreRow-2*round-4);
    }
    void DrawCells(Graphics g,string title,int first,int count,int y,int width){
        TextRenderer.DrawText(g,title,titleFont,new Rectangle(Edge,y,width,Row),first==0 && Finished?Mint:Bronze,Flags);
        int label=Measure("다른 아이템",titleFont)+2*Pad,cell=(width-label+2*Pad)/CoreCount;
        for(int i=0;i<count;i++)DrawItem(g,first+i,i+1,Edge+label+cell*i,y,cell-2*Pad,Row);
    }
    void DrawIcon(Graphics g,int i,int x,int y,int side){
        var box=new Rectangle(x,y,side,side);
        bool isNext=i==nextItem;
        using(var edge=new SolidBrush(isNext?Gold:Frame))g.FillRectangle(edge,box);
        box.Inflate(isNext?-2:-1,isNext?-2:-1);
        using(var empty=new SolidBrush(Depth))g.FillRectangle(empty,box);
        if(icons[i]!=null)g.DrawImage(icons[i],box);
        if(items[i].owned==true)using(var shade=new SolidBrush(Color.FromArgb(130,Depth)))g.FillRectangle(shade,box);
    }
    void DrawMarker(Graphics g,int i,int rank,int x,int y,int height){
        bool owned=items[i].owned==true,isNext=i==nextItem;
        var box=new Rectangle(x,y+(height-Marker)/2,Marker,Marker);
        g.SmoothingMode=SmoothingMode.AntiAlias;
        if(owned){
            float cx=box.X+box.Width/2f,cy=box.Y+box.Height/2f,s=unit*.36f;
            if(i<CoreCount)using(var ring=new Pen(Mint,1.4f))g.DrawEllipse(ring,box.X+1,box.Y+1,box.Width-2,box.Height-2);
            using(var pen=new Pen(Mint,Math.Max(1.6f,unit/7f)))g.DrawLines(pen,new[]{new PointF(cx-s,cy),new PointF(cx-s*.25f,cy+s*.7f),new PointF(cx+s,cy-s*.7f)});
        }else if(isNext){using(var fill=new SolidBrush(Gold))g.FillEllipse(fill,box);}
        else if(i<CoreCount)using(var ring=new Pen(Path,1.4f))g.DrawEllipse(ring,box.X+1,box.Y+1,box.Width-2,box.Height-2);
        g.SmoothingMode=SmoothingMode.None;
        if(!owned)TextRenderer.DrawText(g,rank.ToString(),markFont,box,isNext?Depth:Muted,CenterFlags);
    }
    void DrawItem(Graphics g,int i,int rank,int x,int y,int width,int height){
        bool core=i<CoreCount,owned=items[i].owned==true,isNext=i==nextItem;
        if(isNext){
            var row=strip?new Rectangle(x-Pad/2,y,width+Pad,height):new Rectangle(1,y,Width-2,height);
            Fade(g,row,Color.FromArgb(62,Gold),Color.FromArgb(strip?20:0,Gold),LinearGradientMode.Horizontal);
            using(var stripe=new SolidBrush(Gold))g.FillRectangle(stripe,row.X,y,2,height);
        }
        DrawMarker(g,i,rank,x,y,height);
        // Smaller icons sit on the same centre line as the core icons.
        int side=height==CoreRow?CoreIcon:height-6,column=strip?side:CoreIcon;
        DrawIcon(g,i,x+Marker+unit/2+(column-side)/2,y+(height-side)/2,side);
        int start=x+Marker+unit/2+column+Pad;
        string tag=!core?Percent(items[i].rate):isNext && width>=13*unit?"다음":"";
        int tagWidth=tag.Length==0?0:Measure(tag,titleFont)+Pad,nameWidth=x+width-start-tagWidth;
        if(nameWidth>=3*unit)TextRenderer.DrawText(g,items[i].name,core?titleFont:itemFont,new Rectangle(start,y,nameWidth,height),owned?Muted:Light,Flags);
        if(tagWidth>0)TextRenderer.DrawText(g,tag,titleFont,new Rectangle(x,y,width,height),isNext?Gold:owned?Muted:Light,RightFlags);
    }
    void DisposeFonts(){
        if(itemFont==null)return;
        nameFont.Dispose();titleFont.Dispose();itemFont.Dispose();markFont.Dispose();
        itemFont=null;
    }
    protected override void Dispose(bool disposing){
        if(disposing){revision++;ReleaseIcons();DisposeFonts();}
        base.Dispose(disposing);
    }
}
