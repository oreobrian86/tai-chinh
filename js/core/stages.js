// Tiến độ show (hậu kỳ). work_status cũ (booked/in_progress/done/cancelled) vẫn là nguồn cho công thức tiền,
// được suy ra từ stage: Đã chốt → chưa làm; Đã bàn giao → đã xong (thành công nợ nếu khách chưa trả đủ); còn lại → đang làm.
export const STAGE_KEYS = ['confirmed', 'shot', 'editing', 'draft_sent', 'revising', 'delivered'];

const FLOW = {
  video: ['confirmed', 'shot', 'delivered'],
  other: ['confirmed', 'shot', 'delivered'],
  edit: ['confirmed', 'editing', 'draft_sent', 'delivered'],
  photo: ['confirmed', 'shot', 'editing', 'draft_sent', 'delivered'],
  video_edit: ['confirmed', 'shot', 'editing', 'draft_sent', 'delivered'],
};
export const stageFlow = workType => FLOW[workType] || FLOW.video_edit;

const BASE = { confirmed: 'Đã chốt', shot: 'Đã quay', editing: 'Đang dựng', draft_sent: 'Đã gửi bản nháp', revising: 'Đang sửa', delivered: 'Đã bàn giao', cancelled: 'Đã hủy' };
const PHOTO = { shot: 'Đã chụp', editing: 'Đang chỉnh ảnh', draft_sent: 'Đã gửi ảnh' };
const OTHER = { shot: 'Đã làm' };
export function stageLabel(stage, workType) {
  if (workType === 'photo' && PHOTO[stage]) return PHOTO[stage];
  if (workType === 'other' && OTHER[stage]) return OTHER[stage];
  return BASE[stage] || stage;
}

const FROM_STATUS = { booked: 'confirmed', in_progress: 'shot', done: 'delivered' };
export function jobStage(j) {
  if (j.work_status === 'cancelled') return 'cancelled';
  if (j.stage && STAGE_KEYS.includes(j.stage)) return j.stage;
  return FROM_STATUS[j.work_status] || 'confirmed';
}
export const statusOfStage = s => (s === 'confirmed' ? 'booked' : s === 'delivered' ? 'done' : 'in_progress');
export const stageOfStatus = st => FROM_STATUS[st] || 'confirmed';

/** Bước kế tiếp theo loại việc (Đang sửa → quay lại Đã gửi bản nháp). */
export function nextStage(stage, workType) {
  const f = stageFlow(workType);
  if (stage === 'revising') return 'draft_sent';
  const i = f.indexOf(stage);
  return i >= 0 && i < f.length - 1 ? f[i + 1] : null;
}
