# Site Viewer: ดูโมเดล SketchUp บน iPad

## 1. Export จาก SketchUp (บนคอม)
ปลั๊กอินติดตั้งไว้ใน SketchUp 2025 แล้ว (`site_viewer_export.rb` อยู่ในโฟลเดอร์ Plugins)
1. เปิดไฟล์ .skp ใน SketchUp
2. เมนู **Extensions › Site Viewer › Export for iPad (.glb)**
3. เลือกที่เก็บไฟล์ เช่น OneDrive หรือ `Documents\SiteViewer`

ไฟล์ .glb จะเก็บ Tag, Scene (มุมกล้อง, Tag ที่ซ่อน, Section ที่เปิด), Section Plane, ระยะ Dim, ป้ายข้อความ, เส้น Guide, สีวัสดุ และเส้นขอบไว้ครบ

> ถ้าติดตั้งที่คอมเครื่องอื่น: คัดลอก `site_viewer_export.rb` ไปไว้ที่
> `%APPDATA%\SketchUp\SketchUp 2025\SketchUp\Plugins` แล้วเปิด SketchUp ใหม่

## 2. ส่งไฟล์เข้า iPad
ผ่าน OneDrive, iCloud Drive, AirDrop หรือ LINE ก็ได้ (ไฟล์ต้องอยู่ในแอพ Files)

## 3. เปิดใน Site Viewer บน iPad
1. เปิดลิงก์แอพใน Safari แล้วกด **แชร์ › เพิ่มไปยังหน้าจอโฮม** (ครั้งแรกครั้งเดียว)
2. กด **เปิดไฟล์** แล้วเลือกไฟล์ .glb
3. ไฟล์จะถูกเก็บไว้ในแอพ เปิดซ้ำที่หน้างานได้แม้ไม่มีเน็ต

## เครื่องมือ (แถบขวา)
| ปุ่ม | ใช้ทำอะไร |
|---|---|
| ดู | 1 นิ้วหมุน, 2 นิ้วซูม/เลื่อน, แตะ 2 ครั้งเพื่อหมุนรอบจุดนั้น |
| วัด | แตะ 2 จุด ได้ระยะจริงและ ΔX/ΔY/ΔZ, snap ปลายเส้น/กึ่งกลาง/ขอบ (สี่เหลี่ยมเขียว = ปลาย, วงส้ม = บนเส้น) |
| เขียน | ล็อกมุมมองแล้วเขียน/ไฮไลต์ด้วย Apple Pencil, กด "บันทึกภาพ" เก็บเป็นรูป (มีชื่อโมเดล, Scene, วันเวลา) |
| Tags | เปิด/ปิดแต่ละ Tag, ปุ่ม "เฉพาะ" ให้เห็นแค่ Tag นั้น |
| Scenes | กระโดดไปมุมที่ตั้งไว้ใน SketchUp (Parallel view แสดงแบบ 2D) |
| Section | เปิด Section Plane ที่ตั้งไว้ หรือ "ตัดด่วน" แนวราบ/แกนแดง/แกนเขียว ด้วยแถบเลื่อน |
| Dim | เปิด/ปิดระยะ Dim จากไฟล์ SketchUp (ซ่อนเองเมื่อเล็กเกินอ่าน ถูกบัง หรือซ้อนกัน, เปิดปิดราย Tag ได้ที่ Tags) ตัวเลขเปลี่ยนตามหน่วยที่เลือก |
| ป้าย | เปิด/ปิดป้ายข้อความ (Leader Text) จาก SketchUp |
| Grid | กริดพื้น (ระยะช่องปรับตามขนาดโมเดล เส้นเข้มทุก 5 ช่อง) + เส้น Guide จาก SketchUp |
| X-Ray / เส้น / Fit | โปร่งใส, เปิดปิดเส้นขอบ, ดูทั้งโมเดล |

หน่วย mm / cm / m / ft-in สลับได้มุมขวาบน (ใช้กับการวัดและ Dim)

## ไฟล์ที่เปิดได้
- **.glb** จากปลั๊กอิน Site Viewer (แนะนำ ได้ Tag, Scene, Section, Dim, ป้าย, Guide ครบ)
- .gltf (แบบไฟล์เดียว), .dae, .fbx, .obj, .stl, .3ds, .ply เปิดได้เฉพาะรูปทรง ไฟล์ที่ไม่มีข้อมูลหน่วยจะเดาหน่วยจากขนาดโมเดล
- **.skp เปิดตรงบน iPad ไม่ได้** เพราะ SketchUp ไม่มีตัวอ่านไฟล์สำหรับ iPad/เว็บ ต้อง export จาก SketchUp บนคอมก่อน


## ไฟล์ Navisworks (.nwd / .nwc / .nwf)
.nwd เป็นรูปแบบปิดของ Autodesk ไม่มีตัวอ่านบนเว็บหรือ iPad จึงต้อง export จาก Navisworks บนคอมก่อน
1. เปิดไฟล์ใน Navisworks **Manage** หรือ **Simulate** (Navisworks Freedom ตัวดูฟรี export ไม่ได้)
2. แท็บ **Output** › **Export Scene** › **FBX**
3. ในหน้าต่าง FBX Options: ติ๊ก **Textures** (เลือก Embed) และตั้ง **Convert Units To = Meters** ถ้าไฟล์ใหญ่มากให้เปิด **Polygon Limiting**
4. ส่งไฟล์ .fbx เข้า iPad แล้วเปิดใน Site Viewer

แอพอ่านหน่วยจากไฟล์ FBX และย้ายโมเดลที่อยู่บนพิกัดจริง (หลายร้อย กม. จากจุด 0) มาไว้กลางจอโดยไม่เสียความละเอียด ระยะที่วัดยังถูกต้อง แต่ข้อมูล property ของ Navisworks, viewpoint และ clash ไม่ติดมาใน FBX
