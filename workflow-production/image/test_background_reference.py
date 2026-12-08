import base64
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
from types import SimpleNamespace
import unittest
import zlib

spec=importlib.util.spec_from_file_location('portrait_native',Path(__file__).with_name('portrait-native.py'))
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

def chunk(k,b):
    return struct.pack('>I',len(b))+k+b+struct.pack('>I',zlib.crc32(k+b))
def fixture():
    header=struct.pack('>IIBBBBB',2560,1440,8,2,0,0,0)
    body=zlib.compress((b'\0'+b'\x84\x88\x92'*2560)*1440,level=0)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',header)+chunk(b'IDAT',body)+chunk(b'IEND',b'')
def digest(value):return sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()
class BackgroundReferenceTest(unittest.TestCase):
    def test_whole_plates_edit_the_same_registered_original(self):
        master="# 배경(레이어) 디자인 설계\nFixture"
        design={"categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc","markdown":master,
                "sha256":sha256(master.encode()).hexdigest()}
        pin="a"*64
        request={"title":"Front court","prompt":"Keep dark colors","design":design,
                 "role":"middle","originalSha256":pin,"reference":{"sha256":pin},"wholePlate":"whole-ground"}
        prompt=m.background_layer_prompt(request)
        self.assertIn("Reconstruct matching ground behind all occluding objects",prompt)
        self.assertIn("Edit the attached exact original",prompt)
        props={**request,"role":"near","wholePlate":"whole-props",
               "separationSubjects":[{"kind":"building","zone":"center"},{"kind":"tree","zone":"right"}]}
        prompt=m.background_layer_prompt(props)
        self.assertIn("the house",prompt)
        self.assertIn("building at center, tree at right",prompt)
        self.assertIn("Do not split foreground from middle ground",prompt)
        self.assertTrue(m.background_layer_transparent(props))

    def test_first_separation_uses_same_source_color_authority_for_all_plates(self):
        master="# 배경(레이어) 디자인 설계\nUse a warmer, brighter palette."
        design={"categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc","markdown":master,
                "sha256":sha256(master.encode()).hexdigest()}
        pin="a"*64
        ref={"title":"Front court","prompt":"Emphasize the saturated colors","design":design,
             "originalSha256":pin,"reference":{"sha256":pin}}
        for plate in ({"role":"far","depthStage":True,"stagedDepth":True},
                      {"role":"middle","wholePlate":"whole-ground"},
                      {"role":"near","wholePlate":"whole-props"}):
            with self.subTest(plate=plate):
                prompt=m.background_layer_prompt({**ref,**plate})
                self.assertIn("the only color and lighting authority",prompt)
                self.assertIn("Only where hidden material must be reconstructed",prompt)
                for instruction in ("follow Attachment 1 for color and lighting", "each retained object and surface",
                                    "shadows, midtones and highlights separately", "even locally",
                                    "matching only the average brightness", "reassembled scene",
                                    "even if the overall scene looks equally dark"):
                    self.assertIn(instruction,prompt)
                self.assertLess(prompt.index("[Top-priority source color lock]"),prompt.index(ref["prompt"]))
                self.assertLess(prompt.index("Use a warmer, brighter palette."),prompt.index("[Final check]"))
                self.assertTrue(prompt.endswith("layer ownership and requested alpha intact."))
        variant=m.background_layer_prompt({**ref,"role":"far","regenerateDepth":True})
        self.assertNotIn("[Top-priority source color lock]",variant)
        self.assertNotIn("[Final check]",variant)

    def test_prop_sheet_is_single_edit_with_color_lock(self):
        master="# 배경(레이어) 디자인 설계\nFixture"
        pin="a"*64
        design={"categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc","markdown":master,
                "sha256":sha256(master.encode()).hexdigest()}
        data={"title":"Props","prompt":"Test","design":design,"role":"near","originalSha256":pin,
              "reference":{"sha256":pin},"propSheet":True}
        prompt=m.background_layer_prompt(data)
        self.assertIn("ONE transparent sprite atlas",prompt)
        self.assertIn("COLOR LOCK",prompt)
        self.assertIn("actual source RGB",prompt)
        self.assertIn("will place the crops manually",prompt)
        cli=m.background_prop_sheet_execution_instruction("exact edit cell")
        self.assertIn("Move the intact clusters",cli)
        self.assertIn("absolute scene positions and full-scene framing are not atlas constraints",cli)
        self.assertNotIn("Preserve the source framing",cli)
        self.assertTrue(cli.endswith("exact edit cell"))
        self.assertTrue(m.background_layer_transparent(data))

    def test_continuation_uses_viewpoint_without_inheriting_old_composition(self):
        master="# 배경(레이어) 디자인 설계\nFixture"
        design={"categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc","markdown":master,
                "sha256":sha256(master.encode()).hexdigest()}
        request={"title":"Front court","prompt":"Ritual court fills the middle.","design":design,
                 "role":"original","originalSha256":None,"adaptiveOriginal":True}
        self.assertIn("needs no source",m.background_layer_prompt(request))
        with self.assertRaises(ValueError):
            m.background_layer_prompt({**request,"sceneReferenceViewpoint":"Inside the gate, face the house."})
        ref={**request,"sceneReferenceViewpoint":"Inside the gate, face the house.","reference":{"sha256":"a"*64}}
        prompt=m.background_layer_prompt(ref)
        self.assertIn("Edit the attached environment image",prompt)
        self.assertIn("[Reference viewpoint and looking direction] Inside the gate, face the house.",prompt)
        self.assertIn("[New scene composition request] Ritual court fills the middle.",prompt)
        self.assertNotIn("needs no source",prompt)
        self.assertFalse(m.background_layer_transparent(ref))


    def test_detail_alpha_wording_matches_native_option(self):
        master="# 배경(레이어) 디자인 설계\nTest master"
        pin="a"*64
        for depth,part in (("middle","props"),("middle","path"),("near","props"),("near","path")):
            with self.subTest(depth=depth,part=part):
                r={"title":"Test","prompt":"Gate and ground meet.","design":{
                    "categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc",
                    "markdown":master,"sha256":sha256(master.encode()).hexdigest()},
                    "role":depth,"originalSha256":pin,"splitRole":f"{depth}-{part}",
                    "stagedSplit":True,"reference":{"sha256":pin}}
                prompt=m.background_layer_prompt(r)
                if (depth,part)==("middle","props"):
                    self.assertTrue(m.background_layer_transparent(r))
                    self.assertIn("PNG의 실제 알파 채널",prompt)
                    self.assertTrue(prompt.startswith("첨부한 원본 이미지를 편집해 주세요."))
                    self.assertTrue(prompt.endswith("원본에서 건축물만 분리해 주세요."))
                    self.assertNotIn("Leave genuine alpha",prompt)
                else:
                    self.assertTrue(m.background_layer_transparent(r))
                    self.assertIn("Leave genuine alpha",prompt)
    def test_middle_three_has_distinct_plate_purpose_and_alpha(self):
        master="# 배경(레이어) 디자인 설계\nFixture"
        pin="a"*64
        for plate,keyword,transparent in (("middle-path","playable surface",True),
             ("middle-background","원본에서 자연 요소만 분리해 주세요.",True),("middle-props","원본에서 건축물만 분리해 주세요.",True)):
            with self.subTest(plate=plate):
                data={"title":"Test","prompt":"Scoped brief.","design":{
                    "categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc",
                    "markdown":master,"sha256":sha256(master.encode()).hexdigest()},
                    "role":"middle","originalSha256":pin,"splitRole":plate,
                    "stagedSplit":True,"stagedMiddleThree":True,"reference":{"sha256":pin}}
                prompt=m.background_layer_prompt(data)
                self.assertIn(keyword,prompt)
                if not plate.endswith("-path"):
                    self.assertTrue(prompt.startswith("첨부한 원본 이미지를 편집해 주세요."))
                    self.assertTrue(prompt.endswith(keyword))
                    data["prompt"]="Art direction within this single selected plane only: "+keyword+" / 돌기둥 우선"
                    self.assertTrue(m.background_layer_prompt(data).endswith(keyword+"\n돌기둥 우선"))
                else:
                    self.assertIn("[Notes for this output]",prompt)
                self.assertNotIn("shared notes",prompt)
                self.assertEqual(m.background_layer_transparent(data),transparent)

    def test_all_detail_requests_match_expected_alpha_policy(self):
        for part, role in (("original","original"),("sky","far"),("distant-scenery","middle"),
                           ("middle-path","middle"),("middle-background","middle"),("middle-props","middle"),
                           ("near-path","near"),("near-background","near"),("near-props","near")):
            with self.subTest(part=part):
                self.assertEqual(m.background_layer_transparent({"role":role,"splitRole":part}),
                                 part not in ("original","sky"))

    def test_near_detail_three_is_derived_from_near_source(self):
        master="# 배경(레이어) 디자인 설계\nFixture"
        pin="a"*64
        for plate,keyword in (("near-path","playable surface"),("near-background","원본에서 자연 요소만 분리해 주세요."),("near-props","원본에서 건축물만 분리해 주세요.")):
            data={"title":"Test","prompt":"Scoped brief.","design":{
                "categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc",
                "markdown":master,"sha256":sha256(master.encode()).hexdigest()},
                "role":"near","originalSha256":pin,"splitRole":plate,
                "stagedSplit":True,"stagedNearThree":True,"reference":{"sha256":pin}}
            prompt=m.background_layer_prompt(data)
            self.assertIn(keyword,prompt)
            if plate in ("near-props","near-background"):
                self.assertTrue(prompt.startswith("첨부한 원본 이미지를 편집해 주세요."))
                self.assertTrue(prompt.endswith(keyword))
            else:
                self.assertIn("[Notes for this output]",prompt)
            self.assertTrue(m.background_layer_transparent(data))

    def test_separation_preflight_uses_user_brief_reference_and_result_in_render_prompt(self):
        from unittest.mock import patch
        from threading import Event
        raw=fixture();pin=sha256(raw).hexdigest();master="# 배경(레이어) 디자인 설계\nFixture"
        base={"title":"Test","prompt":"Art direction within this single selected plane only: 원본에서 자연 요소만 분리해 주세요. / 왼쪽 대숲 우선",
              "design":{"categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc","markdown":master,"sha256":sha256(master.encode()).hexdigest()},
              "role":"middle","originalSha256":pin,"splitRole":"middle-background",
              "stagedSplit":True,"stagedMiddleThree":True,"reference":{"sha256":pin,"base64":base64.b64encode(raw).decode()}}
        subjects=[{"kind":"bamboo","zone":"left"}]
        def classify(binary,root,prompt,schema,timeout,limit,*,local_images,classify_only):
            self.assertTrue(classify_only)
            self.assertEqual(local_images[0].read_bytes(),raw)
            self.assertIn("원본에서 자연 요소만 분리해 주세요.\n왼쪽 대숲 우선",prompt)
            return {"decision":"present","subjects":subjects},None,None
        with patch.object(m,"bind",return_value=(None,)*7),patch.object(m,"read_config",return_value={"binary":"codex"}):
            session=SimpleNamespace(stopped=Event(),run=classify)
            checked=m.run(session,{"mode":"check-background-separation","data":base},None,None)
            self.assertEqual(checked["subjects"],subjects)
            prompt=m.background_layer_prompt({**base,"separationSubjects":checked["subjects"]})
            self.assertIn("왼쪽 대숲 우선",prompt)
            self.assertIn("bamboo (left)",prompt)
            with self.assertRaisesRegex(ValueError,"BACKGROUND_ARCHITECTURE_CHECK_INVALID"):
                m.background_layer_prompt({**base,"separationSubjects":[{"kind":"gate","zone":"left"}]})
            session.run=lambda *_args,**_kwargs:({"decision":"absent","subjects":subjects},None,None)
            with self.assertRaisesRegex(ValueError,"BACKGROUND_ARCHITECTURE_CHECK_INVALID"):
                m.run(session,{"mode":"check-background-separation","data":base},None,None)

    def test_edit_wording_is_not_sent_for_original_generation(self):
        master="# 배경(레이어) 디자인 설계\nFixture"
        data={"title":"Test","prompt":"New bamboo grove.","design":{
            "categoryId":"category.add.f32e8c81a6de299eb8dca2007545cdfc",
            "markdown":master,"sha256":sha256(master.encode()).hexdigest()},
            "role":"original","originalSha256":None,"adaptiveOriginal":True}
        prompt=m.background_layer_prompt(data)
        self.assertNotIn("원본 이미지를 편집",prompt)
        self.assertIn("New bamboo grove.",prompt)
        self.assertNotIn("[Top-priority source color lock]",prompt)
        self.assertNotIn("[Final check]",prompt)

    def test_exact_large_background_bytes_and_manifest_remain_unchanged(self):
        raw=fixture(); self.assertGreater(len(raw),5*1024*1024)
        h=sha256(raw).hexdigest()
        pairs=SimpleNamespace(durable=lambda p,b:p.write_bytes(b),digest=digest,
                              reference=lambda *_:self.fail('must not route background to portrait scope'))
        with tempfile.TemporaryDirectory() as td:
            root=Path(td).resolve()
            manifest=m.prepare_reference({'reference':{'assetId':h+'.png','sha256':h,'base64':base64.b64encode(raw).decode()}},pairs,root,background=True)
            p=Path(manifest['references'][0]['localPath'])
            self.assertEqual(p.read_bytes(),raw)
            req={'providerId':'codex.image_gen','toolName':'image_gen.imagegen',
                 'arguments':{'prompt':'Keep layout.','referenced_image_paths':[str(p)],'transparent_background':False},
                 'metadata':{'referenceManifest':manifest}}
            claim={'index':0,'providerRequest':req,'providerRequestHash':digest(req),'referenceManifest':manifest}
            self.assertEqual(m.checked_background_reference(claim,[p.parent],digest),req)
            with self.assertRaisesRegex(ValueError,'SCOPE_DENIED'):
                m.checked_background_reference(claim,[root],digest)
            p.write_bytes(raw[:-1]+b'X')
            with self.assertRaisesRegex(ValueError,'BYTES_CHANGED'):
                m.checked_background_reference(claim,[p.parent],digest)
            with self.assertRaises(ValueError):
                m.validate_background_reference(raw[:-1]+b'X')
if __name__=='__main__':unittest.main()
