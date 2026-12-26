/* ------------------------------------------------------------------------------------------------
 * The shipped JSON templates (M06-1c 8.1).
 *
 * A description of a schema is not a document a person can hand to a model. These are the real
 * thing: valid, filled examples that the import dialogs offer as "Tai template JSON" and that ship
 * in the repository beside `docs/ECHOO_SCRIPT_V1.md`, `docs/ECHOO_SCRIPT_V2.md` and `docs/ECHOO_PLAN_V1.md`.
 *
 * They live here, in the dependency-free contracts module, because the browser has to hand one to a
 * person without a network round trip. `tests/unit/studio-script-import.test.ts` asserts that each
 * constant is identical to the file it ships as, and that each one still parses through the real
 * validator - a template that had stopped being valid would be worse than none.
 * ---------------------------------------------------------------------------------------------- */

export const ECHOO_SCRIPT_V1_TEMPLATE = `{
  "schema_version": "echoo-script-v1",
  "content": {
    "title": "Video đi dạo của Tiểu Hoa",
    "summary": "Tiểu Hoa đi dạo ở Vũng Tàu, lifestyle nhẹ nhàng.",
    "media_type": "video",
    "default_aspect_ratio": "9:16",
    "target_duration_sec": 24
  },
  "scenes": [
    {
      "order": 1,
      "title": "Bắt đầu chuyến đi",
      "duration_sec": 8,
      "visual_description": "Tiểu Hoa mặc trang phục du lịch nhẹ nhàng, bước đi trên con đường gần biển, quay đầu nhìn camera và mỉm cười.",
      "character_hints": ["Tiểu Hoa"],
      "reference_requirements": [
        {
          "type": "character_look",
          "label": "Trang phục đi biển",
          "description": "Casual sáng màu."
        }
      ],
      "dialogue": "",
      "voice_over": "",
      "on_screen_text": "",
      "camera": "Medium shot, tracking nhẹ từ phía trước.",
      "audio_notes": "Âm thanh đường phố và tiếng biển nhẹ.",
      "storyboard_prompt": "Young Vietnamese woman walking near the beach in Vung Tau, casual travel outfit, soft natural smile, vertical composition.",
      "generation_notes": "Giữ khuôn mặt và ngoại hình Tiểu Hoa nhất quán."
    },
    {
      "order": 2,
      "title": "Dừng lại ngắm biển",
      "duration_sec": 8,
      "visual_description": "Tiểu Hoa dừng ở lan can, tựa tay nhìn ra biển, gió thổi nhẹ vào tóc.",
      "character_hints": ["Tiểu Hoa"],
      "reference_requirements": [],
      "dialogue": "",
      "voice_over": "Biển hôm nay êm thật.",
      "on_screen_text": "Vũng Tàu",
      "camera": "Medium close-up từ bên hông, máy đứng yên.",
      "audio_notes": "Tiếng sóng rõ hơn, nhạc nền nhỏ dần.",
      "storyboard_prompt": "Young Vietnamese woman leaning on a seaside railing, looking out at the ocean, wind in her hair, vertical composition.",
      "generation_notes": "Giữ nguyên trang phục của cảnh 1."
    },
    {
      "order": 3,
      "title": "Kết thúc bằng nụ cười",
      "duration_sec": 8,
      "visual_description": "Tiểu Hoa quay lại nhìn camera, cười và vẫy tay tạm biệt.",
      "character_hints": ["Tiểu Hoa"],
      "reference_requirements": [],
      "dialogue": "Hẹn gặp lại nha!",
      "voice_over": "",
      "on_screen_text": "",
      "camera": "Close-up, máy hơi hạ thấp.",
      "audio_notes": "Nhạc nền kết bài.",
      "storyboard_prompt": "Young Vietnamese woman smiling and waving at the camera, seaside background at golden hour, vertical composition.",
      "generation_notes": "Ánh sáng cuối chiều, giữ tông màu ấm."
    }
  ]
}
`;

export const ECHOO_PLAN_V1_TEMPLATE = `{
  "schema_version": "echoo-plan-v1",
  "plan": {
    "title": "30 ngày ra mắt Tiểu Hoa",
    "summary": "Chuỗi nội dung lifestyle giới thiệu KOC.",
    "day_count": 3,
    "start_date": "2026-09-10"
  },
  "days": [
    {
      "day": 1,
      "date": "2026-09-10",
      "note": "Ngày ra mắt",
      "contents": [
        {
          "content": {
            "title": "KOC debut",
            "summary": "Giới thiệu Tiểu Hoa bằng một khung hình duy nhất.",
            "media_type": "image",
            "default_aspect_ratio": "9:16",
            "target_duration_sec": 1
          },
          "scenes": [
            {
              "order": 1,
              "title": "Chân dung ra mắt",
              "duration_sec": 1,
              "visual_description": "Tiểu Hoa nhìn thẳng camera, nền sáng, biểu cảm tự tin và thân thiện.",
              "character_hints": ["Tiểu Hoa"],
              "reference_requirements": [
                {
                  "type": "character_look",
                  "label": "Trang phục ra mắt",
                  "description": "Tối giản, tông sáng."
                }
              ],
              "dialogue": "",
              "voice_over": "",
              "on_screen_text": "Xin chào, mình là Tiểu Hoa",
              "camera": "Portrait, close-up.",
              "audio_notes": "",
              "storyboard_prompt": "Portrait of a young Vietnamese woman looking straight at the camera, bright clean background, confident friendly expression, vertical composition.",
              "generation_notes": "Đây là ảnh mỏ neo cho cả chuỗi; giữ khuôn mặt nhất quán."
            }
          ]
        }
      ]
    },
    {
      "day": 2,
      "date": "2026-09-11",
      "note": "Đi chơi",
      "contents": [
        {
          "content": {
            "title": "Một buổi sáng ở Vũng Tàu",
            "summary": "Tiểu Hoa đi dạo biển buổi sáng.",
            "media_type": "video",
            "default_aspect_ratio": "9:16",
            "target_duration_sec": 16
          },
          "scenes": [
            {
              "order": 1,
              "title": "Bước ra đường ven biển",
              "duration_sec": 8,
              "visual_description": "Tiểu Hoa bước đi trên con đường gần biển, quay đầu nhìn camera và mỉm cười.",
              "character_hints": ["Tiểu Hoa"],
              "reference_requirements": [],
              "dialogue": "",
              "voice_over": "",
              "on_screen_text": "",
              "camera": "Medium shot, tracking nhẹ từ phía trước.",
              "audio_notes": "Âm thanh đường phố và tiếng biển nhẹ.",
              "storyboard_prompt": "Young Vietnamese woman walking near the beach in the morning, casual outfit, vertical composition.",
              "generation_notes": "Giữ ngoại hình nhất quán với ngày 1."
            },
            {
              "order": 2,
              "title": "Dừng lại ngắm biển",
              "duration_sec": 8,
              "visual_description": "Tiểu Hoa tựa vào lan can nhìn ra biển, gió thổi nhẹ vào tóc.",
              "character_hints": ["Tiểu Hoa"],
              "reference_requirements": [],
              "dialogue": "",
              "voice_over": "Biển sáng nay êm thật.",
              "on_screen_text": "",
              "camera": "Medium close-up từ bên hông.",
              "audio_notes": "Tiếng sóng rõ hơn.",
              "storyboard_prompt": "Young Vietnamese woman leaning on a seaside railing looking at the ocean, morning light, vertical composition.",
              "generation_notes": "Giữ nguyên trang phục trong cùng nội dung."
            }
          ]
        }
      ]
    },
    {
      "day": 3,
      "date": "2026-09-12",
      "note": "Nhảy trước camera",
      "contents": [
        {
          "content": {
            "title": "Bắt trend nhảy",
            "summary": "Một đoạn nhảy ngắn theo nhạc đang thịnh hành.",
            "media_type": "video",
            "default_aspect_ratio": "9:16",
            "target_duration_sec": 8
          },
          "scenes": [
            {
              "order": 1,
              "title": "Đoạn nhảy",
              "duration_sec": 8,
              "visual_description": "Tiểu Hoa nhảy một đoạn ngắn trước camera trong phòng khách sáng sủa.",
              "character_hints": ["Tiểu Hoa"],
              "reference_requirements": [
                {
                  "type": "location",
                  "label": "Phòng khách",
                  "description": "Sáng, tối giản, có cửa sổ lớn."
                }
              ],
              "dialogue": "",
              "voice_over": "",
              "on_screen_text": "",
              "camera": "Full body, máy đứng yên.",
              "audio_notes": "Nhạc nền theo trend.",
              "storyboard_prompt": "Young Vietnamese woman dancing in a bright minimal living room with a large window, full body, vertical composition.",
              "generation_notes": "Giữ toàn thân trong khung suốt cảnh."
            }
          ]
        }
      ]
    }
  ]
}
`;

/**
 * `echoo-script-v2` (M06-2a, design §1.2.1): scenes carry narrative and needs, shots carry the
 * generation data. Ships as `docs/ECHOO_SCRIPT_V2.template.json`.
 */
export const ECHOO_SCRIPT_V2_TEMPLATE = `{
  "schema_version": "echoo-script-v2",
  "content": {
    "title": "Video đi dạo của Tiểu Hoa",
    "summary": "Tiểu Hoa đi dạo ở Vũng Tàu, lifestyle nhẹ nhàng.",
    "media_type": "video",
    "default_aspect_ratio": "9:16",
    "target_duration_sec": 32
  },
  "scenes": [
    {
      "order": 1,
      "title": "Bắt đầu chuyến đi",
      "narrative": "Tiểu Hoa đến con đường ven biển, vui vẻ bắt đầu buổi dạo chơi.",
      "character_hints": ["Tiểu Hoa"],
      "reference_requirements": [
        {
          "type": "character_look",
          "label": "Trang phục đi biển",
          "description": "Casual sáng màu."
        }
      ],
      "audio_notes": "Âm thanh đường phố và tiếng biển nhẹ.",
      "shots": [
        {
          "order": 1,
          "duration_sec": 8,
          "visual_description": "Toàn cảnh con đường ven biển, Tiểu Hoa bước vào khung hình từ bên trái.",
          "camera": "Wide shot, máy đứng yên.",
          "dialogue": "",
          "voice_over": "",
          "on_screen_text": "Vũng Tàu",
          "storyboard_prompt": "Young Vietnamese woman entering a seaside road from the left, wide shot, vertical.",
          "generation_notes": "Giữ khuôn mặt và ngoại hình Tiểu Hoa nhất quán."
        },
        {
          "order": 2,
          "duration_sec": 8,
          "visual_description": "Cận cảnh Tiểu Hoa quay đầu nhìn camera và mỉm cười.",
          "camera": "Medium close-up, tracking nhẹ từ phía trước.",
          "dialogue": "",
          "voice_over": "",
          "on_screen_text": "",
          "storyboard_prompt": "Close-up of a young Vietnamese woman turning to the camera and smiling, seaside road, vertical.",
          "generation_notes": "Giữ nguyên trang phục của shot 1."
        }
      ]
    },
    {
      "order": 2,
      "title": "Dừng lại ngắm biển",
      "narrative": "Tiểu Hoa dừng ở lan can, nhìn ra biển rồi vẫy tay tạm biệt.",
      "character_hints": ["Tiểu Hoa"],
      "reference_requirements": [],
      "audio_notes": "Tiếng sóng rõ hơn, nhạc nền nhỏ dần.",
      "shots": [
        {
          "order": 1,
          "duration_sec": 8,
          "visual_description": "Tiểu Hoa tựa tay vào lan can nhìn ra biển, gió thổi nhẹ vào tóc.",
          "camera": "Medium shot từ bên hông, máy đứng yên.",
          "dialogue": "",
          "voice_over": "Biển hôm nay êm thật.",
          "on_screen_text": "",
          "storyboard_prompt": "Young Vietnamese woman leaning on a seaside railing looking at the ocean, wind in her hair, vertical.",
          "generation_notes": "Giữ nguyên trang phục của cảnh 1."
        },
        {
          "order": 2,
          "duration_sec": 8,
          "visual_description": "Tiểu Hoa quay lại nhìn camera, cười và vẫy tay tạm biệt.",
          "camera": "Close-up, máy hơi hạ thấp.",
          "dialogue": "Hẹn gặp lại nha!",
          "voice_over": "",
          "on_screen_text": "",
          "storyboard_prompt": "Young Vietnamese woman smiling and waving at the camera, seaside at golden hour, vertical.",
          "generation_notes": "Ánh sáng cuối chiều, giữ tông màu ấm."
        }
      ]
    }
  ]
}
`;

/**
 * The Vietnamese ChatGPT prompt for `echoo-script-v1`, offered by the import dialog's copy action and
 * printed in `docs/ECHOO_SCRIPT_V1.md`. In v1 each scene is one generation, so its guidance is about
 * scene length; only v2 splits a scene into shots.
 */
export const ECHOO_SCRIPT_V1_PROMPT_VI = `Bạn là biên kịch và storyboard planner cho hệ thống Echoo Studio.
Hãy tạo kịch bản theo yêu cầu tôi cung cấp và trả về JSON hợp lệ theo schema Echoo bên dưới.

QUY TẮC BẮT BUỘC
1. Chỉ trả JSON thuần. Không markdown, không rào JSON, không giải thích trước hoặc sau.
2. schema_version luôn là echoo-script-v1.
3. scenes là một array đúng thứ tự câu chuyện.
4. Mỗi scene bắt buộc có: order, duration_sec, visual_description.
5. KHÔNG tạo bất kỳ id nào: không asset_id, character_id, provider_id, job_id, reference_id hoặc URL media.
6. Biết tên nhân vật thì chỉ đưa tên vào character_hints.
7. Nhu cầu tư liệu dùng reference_requirements; đây là nhu cầu, không phải asset.
8. storyboard_prompt viết bằng tiếng Anh, mô tả MỘT khung hình mở đầu của scene.
9. Không chọn provider, model hay nhà cung cấp AI.

HƯỚNG DẪN CHẤT LƯỢNG (video TikTok)
- Trong echoo-script-v1, mỗi scene là MỘT lần tạo video độc lập. Không chia nhỏ scene.
- Cho mỗi scene một duration_sec mà mô hình tạo được trong một lần, thường 8–10 giây
  (Veo 3.1 tạo tối đa 8 giây, Omni 1.2 tạo 3–15 giây, chế độ Frames tối đa 10 giây). Câu chuyện dài hơn thì thêm scene,
  không kéo dài một scene.
- Tổng duration_sec của mọi scene nên gần target_duration_sec.
- visual_description phải cụ thể: chủ thể, hành động, bối cảnh, ánh sáng, khung hình
  (cận cảnh, trung cảnh, toàn cảnh).
- Giữ ngoại hình mỗi nhân vật nhất quán qua mọi scene: khuôn mặt, tóc, trang phục. Chỉ khai báo
  nhân vật bằng tên trong character_hints.
- Giữ continuity từ scene này sang scene kế tiếp: trang phục, đạo cụ, bối cảnh, ánh sáng và hướng
  chuyển động nối tiếp nhau.
- Không ghi id, URL, tên provider hay model ở bất kỳ trường nào.

GIÁ TRỊ ĐƯỢC PHÉP
- content.media_type: image hoặc video.
- content.default_aspect_ratio: 9:16, 16:9, 1:1 hoặc 4:5.
- reference_requirements[].type: character_look, product, location, style hoặc other.

VÍ DỤ JSON HỢP LỆ
{
  "schema_version": "echoo-script-v1",
  "content": {
    "title": "Video đi dạo của Tiểu Hoa",
    "summary": "Tiểu Hoa đi dạo gần biển.",
    "media_type": "video",
    "default_aspect_ratio": "9:16",
    "target_duration_sec": 24
  },
  "scenes": [{
    "order": 1,
    "title": "Bắt đầu chuyến đi",
    "duration_sec": 8,
    "visual_description": "Tiểu Hoa bước đi trên con đường gần biển.",
    "character_hints": ["Tiểu Hoa"],
    "reference_requirements": [{
      "type": "character_look",
      "label": "Trang phục đi biển",
      "description": "Casual sáng màu."
    }],
    "storyboard_prompt": "Young Vietnamese woman walking near the beach, vertical composition."
  }]
}

YÊU CẦU NỘI DUNG CỦA TÔI
[VIẾT YÊU CẦU Ở ĐÂY]`;

/**
 * The Vietnamese ChatGPT prompt for `echoo-script-v2` (design §1.2.4), offered by the import dialog's
 * copy action beside the v1 prompt and printed in `docs/ECHOO_SCRIPT_V2.md`.
 */
export const ECHOO_SCRIPT_V2_PROMPT_VI = `Bạn là biên kịch và storyboard planner cho hệ thống Echoo Studio.
Hãy tạo kịch bản theo yêu cầu tôi cung cấp và trả về JSON hợp lệ theo schema Echoo bên dưới.

QUY TẮC BẮT BUỘC
1.  Chỉ trả JSON thuần. Không markdown, không rào \`\`\`json, không giải thích trước hoặc sau.
2.  schema_version luôn là echoo-script-v2.
3.  scenes là một array đúng thứ tự câu chuyện. Mỗi scene là một nhịp kể chuyện.
4.  Mỗi scene bắt buộc có: order và shots. narrative là mô tả câu chuyện của cả scene.
5.  shots là các cảnh quay của scene, đúng thứ tự. Mỗi shot bắt buộc có: order, duration_sec,
    visual_description. Mỗi shot là MỘT lần tạo video riêng.
6.  camera, dialogue, voice_over, on_screen_text, storyboard_prompt, generation_notes thuộc về
    SHOT, không đặt ở scene.
7.  KHÔNG tạo bất kỳ id nào — không shot_id, scene_id, asset_id, character_id, provider_id,
    job_id, không URL media.
8.  Biết tên nhân vật thì chỉ đưa tên vào character_hints của scene.
9.  Cần sản phẩm, trang phục, bối cảnh hay vật tham chiếu thì dùng reference_requirements của
    scene — đó là NHU CẦU tư liệu, không phải tư liệu.
10. storyboard_prompt viết bằng tiếng Anh, mô tả MỘT khung hình mở đầu của shot.
11. generation_notes chỉ ghi constraint quan trọng cho việc tạo hình/video của shot.
12. Tổng duration của mọi shot nên gần target_duration_sec. Giữ continuity giữa các shot.
13. Không chọn provider, model hay nhà cung cấp AI.

HƯỚNG DẪN CHẤT LƯỢNG (video TikTok theo shot)
- Chia mỗi scene thành các shot ngắn, mỗi shot tối đa 8–10 giây (Veo 3.1 tạo tối đa 8 giây,
  Omni 1.2 tạo 3–15 giây, chế độ Frames tối đa 10 giây). Hành động dài hơn thì thêm shot, không kéo dài một shot.
- Tổng duration_sec của mọi shot nên gần target_duration_sec.
- visual_description của shot phải cụ thể: chủ thể, hành động, bối cảnh, ánh sáng, khung hình
  (cận cảnh, trung cảnh, toàn cảnh).
- Giữ ngoại hình mỗi nhân vật nhất quán qua mọi shot: khuôn mặt, tóc, trang phục. Chỉ khai báo
  nhân vật bằng tên trong character_hints của scene.
- Giữ continuity từ shot này sang shot kế tiếp: trang phục, đạo cụ, bối cảnh, ánh sáng và hướng
  chuyển động nối tiếp nhau.
- Không ghi id, URL, tên provider hay model ở bất kỳ trường nào.

SCHEMA
{ "schema_version": "echoo-script-v2",
  "content": { "title": "", "summary": "", "media_type": "video | image",
               "default_aspect_ratio": "9:16 | 16:9 | 1:1 | 4:5", "target_duration_sec": 0 },
  "scenes": [ { "order": 1, "title": "", "narrative": "",
                "character_hints": [""],
                "reference_requirements": [ { "type": "character_look | product | location | style | other",
                                              "label": "", "description": "" } ],
                "audio_notes": "",
                "shots": [ { "order": 1, "duration_sec": 8, "visual_description": "",
                             "camera": "", "dialogue": "", "voice_over": "", "on_screen_text": "",
                             "storyboard_prompt": "", "generation_notes": "" } ] } ] }

YÊU CẦU NỘI DUNG CỦA TÔI
[VIẾT YÊU CẦU Ở ĐÂY]`;
