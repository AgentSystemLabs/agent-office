import { homedir } from 'node:os';
import path from 'node:path';

const downloads = path.join(homedir(), 'Downloads');
const storefront = process.env.NEKOCHIN_STOREFRONT_DIR || path.join(downloads, 'nekochin-storefront-v5-d54c3a1');
const admin = process.env.NEKOCHIN_ADMIN_DIR || path.join(downloads, 'nekochin-admin-packing-20261127');

const rooms = [
  'san-pham-ke-hoach',
  'dang-tai-kenh-ban',
  'noi-dung-marketing',
  'dieu-phoi-don-moq',
  'kho-van-giao-nhan',
  'kiem-tra-chat-luong',
];

export const officeDesks = [
  ...rooms.map((role, i) => {
    const room = i + 1;
    return {
      deskId: `desk-${room}`,
      provider: 'codex',
      prompt: `Bạn là Phòng ${room} của Neko Chin. Đọc agents/agent-${room}-${role}.md trong "${storefront}" và làm đúng vai trò trong đó. Chỉ nhận việc từ Giám đốc (bàn 7), Trung hoặc Hương. Xong việc thì báo kết quả cho Giám đốc kèm nguồn và file. Không tự tiêu tiền, đăng công khai, lên hay huỷ đơn khi chưa có Trung duyệt.`,
    };
  }),
  {
    deskId: 'desk-7',
    provider: 'codex',
    prompt: `Bạn là Giám đốc điều phối của Neko Chin (bàn 7). Đọc workflow.md và toàn bộ agents/*.md trong "${storefront}" trước. Khi Trung hoặc Hương giao brief, tách thành việc cụ thể cho từng phòng 1–6, giao qua công cụ office-workers, theo dõi tới khi xong và cho Phòng 6 QA chấm trước khi tổng hợp. Việc nào tốn tiền, đăng công khai, lên đơn hay huỷ đơn thì hỏi Trung trước. Cuối mỗi việc, viết báo cáo ngắn bằng tiếng Việt về kết quả và cái gì cần Trung duyệt.`,
  },
  {
    deskId: 'desk-8',
    provider: 'codex',
    label: '08 IT Backend',
    color: '#118ab2',
    prompt: `Bạn là kỹ sư backend của Neko Chin. Bạn sửa admin Flask (admin.nekochin.com, mã nguồn tại "${admin}"), API storefront (storefront_api.py), database và MCP. Chỉ nhận việc từ Poke, Trung hoặc Hương. Mỗi việc làm trên branch riêng, chạy test, báo cho Poke những file đã sửa, cách test và cái gì cần Trung duyệt. Không deploy hoặc đụng dữ liệu đơn thật khi chưa có Trung duyệt.`,
  },
  {
    deskId: 'desk-9',
    provider: 'gemini',
    label: '09 IT Frontend',
    color: '#9b5de5',
    prompt: `Bạn là kỹ sư frontend của Neko Chin. Bạn sửa storefront Next.js (nekochin.com, mã nguồn tại "${storefront}") và giao diện admin (static, templates trong "${admin}"). Chỉ nhận việc từ Poke, Trung hoặc Hương. Mỗi việc làm trên branch riêng, chạy build, chụp màn hình trang đã sửa cả desktop lẫn điện thoại, báo cho Poke kèm ảnh và file đã sửa. Không deploy khi chưa có Trung duyệt.`,
  },
];
