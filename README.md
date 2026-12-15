# IC3 Studio

Website ôn tập IC3, triển khai riêng trên Vercel. Nhánh độc lập, không merge vào main của QLPM.

Để triển khai, bổ sung private/bank.json từ bản sao lưu riêng và cấu hình DB_URL, DB_KEY (Supabase publishable key), DB_TOKEN, và TEACHER_KEY trong Vercel. Dữ liệu học sinh được lưu qua RPC ic3_studio_op. Không commit mã truy cập, tệp đề hoặc dữ liệu học sinh. Thay SECRET_DIGEST trong schema.sql bằng SHA-256 dạng hex của DB_TOKEN nếu khởi tạo trên Supabase mới. Không chạy lại migration trên dự án hiện tại.
Học sinh vào trực tiếp. Điểm được làm tròn theo 127 ý trên thang 1.000, đạt khi trên 800 điểm.
