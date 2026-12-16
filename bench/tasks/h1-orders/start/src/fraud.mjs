// Gọi dịch vụ chấm điểm rủi ro. Ở môi trường thật đây là một request mạng.
export async function riskScore(user, items) {
  await new Promise((r) => setTimeout(r, 15));
  return items.length > 50 ? 0.9 : 0.1;
}
