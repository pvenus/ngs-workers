import importlib.util,io,unittest
from pathlib import Path
from PIL import Image
S=importlib.util.spec_from_file_location('static_pixel',Path(__file__).with_name('postprocess-pixel.py'))
m=importlib.util.module_from_spec(S);S.loader.exec_module(m)

def png(image):
    buf=io.BytesIO();image.save(buf,format='PNG');return buf.getvalue()

class Tests(unittest.TestCase):
    def test_fit_then_distinct_color_and_alpha_cleanup_preserve_raw(self):
        src=Image.new('RGBA',(256,192),(250,0,250,0))
        src.paste((10,20,30,180),(20,20,230,172))
        for y in range(28,164):
            for x in range(30,226):
                src.putpixel((x,y),(x%256,y%256,(x+y)%256,255))
        raw=png(src);reduced=m.resize_candidate(src)
        self.assertGreater(len({p[:3] for p in reduced if p[3]}),32)
        self.assertEqual(m.process(raw),m.process(raw))
        output=m.process(raw);self.assertNotEqual(raw,output)
        with Image.open(io.BytesIO(output)) as result:
            self.assertEqual(result.mode,'RGBA');self.assertEqual(result.size,(128,128))
            colors=set(result.getdata())
            self.assertEqual({p[3] for p in colors},{0,255})
            self.assertLessEqual(len({p[:3] for p in colors if p[3]}),32)
            self.assertEqual({p for p in colors if not p[3]},{(0,0,0,0)})
            left,top,right,bottom=result.getchannel('A').getbbox()
            self.assertTrue(0<left<right<128 and 0<top<bottom<128)
            self.assertGreater(top,left)
        self.assertEqual(raw,png(src))
    def test_transparent_rgb_never_bleeds(self):
        a=Image.new('RGBA',(256,256),(255,0,255,0))
        b=Image.new('RGBA',(256,256),(0,255,0,0))
        for im in (a,b):
            im.paste((21,27,40,255),(45,35,207,241))
        self.assertEqual(m.process(png(a)),m.process(png(b)))
    def test_reduction_and_real_alpha_required(self):
        for img,code in ((Image.new('RGBA',(128,128)), 'NOT_REDUCED'),
                         (Image.new('RGBA',(256,256),(31,29,7,255)),'ALPHA_REQUIRED'),
                         (Image.new('RGBA',(256,256),(31,29,7,0)),'FOREGROUND_INVALID')):
            with self.subTest(code=code),self.assertRaisesRegex(ValueError,code):m.process(png(img))
    def test_portrait_pixel_lane_fits_raw_generator_canvas(self):
        image=Image.new('RGBA',(80,40),(20,50,80,255))
        result=Image.open(io.BytesIO(m.process_production(png(image),'portrait-pixel',30,30)))
        self.assertEqual(result.size,(30,30))
        self.assertEqual(result.getchannel('A').getbbox(),(0,7,30,22))
    def test_sprite_lanes_fit_original_silhouette_to_fixed_transparent_canvas(self):
        image=Image.new('RGBA',(1040,1440),(211,8,135,0))
        image.paste((10,25,110,255),(200,100,760,1220))
        for i in range(64):
            image.paste((i*3,80,20,255),(220+i*8,140,228+i*8,900))
        raw=png(image)
        for stage in ('portrait-sprite-quarter','portrait-sprite-pixel'):
            with self.subTest(stage=stage):
                result=Image.open(io.BytesIO(m.process_production(raw,stage,448,352)))
                self.assertEqual(result.mode,'RGBA')
                self.assertEqual(result.size,(448,352))
                self.assertEqual(result.getchannel('A').getbbox(),(152,38,296,326))
                self.assertEqual(result.getpixel((0,0)),(0,0,0,0))
                self.assertEqual(result.getpixel((224,326)),(0,0,0,0))
                if stage=='portrait-sprite-pixel':
                    colors={p for p in result.getdata() if p[3]}
                    self.assertLessEqual(len(colors),32)
                    self.assertTrue(all(p[3]==255 for p in colors))
        self.assertEqual(png(image),raw)

    def test_sprite_lanes_reject_excessive_width_instead_of_stretch_or_clip(self):
        image=Image.new('RGBA',(900,750))
        image.paste((5,10,20,255),(20,20,880,250))
        raw=png(image)
        with self.assertRaisesRegex(ValueError,'SUBJECT_TOO_WIDE'):
            m.process_production(raw,'portrait-sprite-quarter',448,352)
        with self.assertRaisesRegex(ValueError,'SPRITE_CANVAS'):
            m.process_production(raw,'portrait-sprite-pixel',449,352)

    def test_new_sprite_lanes_use_source_quarter_and_keep_full_layout(self):
        image=Image.new('RGBA',(1842,854))
        image.paste((10,100,90,255),(40,220,1810,650))
        raw=png(image)
        for stage in ('portrait-sprite-quarter','portrait-sprite-pixel'):
            with self.subTest(stage=stage):
                result=Image.open(io.BytesIO(m.process_production(raw,stage,461,214)))
                self.assertEqual(result.size,(461,214))
                self.assertEqual(result.getpixel((0,0)),(0,0,0,0))
                x0,y0,x1,y1=result.getchannel('A').point(lambda a:255 if a>=128 else 0).getbbox()
                self.assertTrue(x0>=7 and x1>=449 and x1<=455)
                self.assertTrue(y0>=52 and y1<=165)
                with self.assertRaisesRegex(ValueError,'SPRITE_CANVAS'):
                    m.process_production(raw,stage,461,215)

    def test_animated_png_and_non_png_rejected(self):
        im=Image.new('RGBA',(256,256));buf=io.BytesIO()
        im.save(buf,format='PNG',save_all=True,append_images=[Image.new('RGBA',im.size,(223,0,23,255))],duration=100,loop=0)
        with self.assertRaisesRegex(ValueError,'SOURCE_INVALID'):m.process(buf.getvalue())
        buf=io.BytesIO();im.convert('RGB').save(buf,format='JPEG')
        with self.assertRaisesRegex(ValueError,'SOURCE_INVALID'):m.process(buf.getvalue())
if __name__=='__main__':unittest.main()
