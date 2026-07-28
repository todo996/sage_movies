# Task.md

## Muc tieu

Trien khai huong `Resolver Server` de:

- giam toi da hoac loai bo popup/tab moi do player iframe ben thu 3 gay ra
- uu tien phat bang direct stream `m3u8/mp4`
- chi fallback ve `iframe` khi resolver that bai
- khong lam hong luong xem phim hien tai

Tai lieu nen doc kem:

- [RESOLVER_SERVER_GUIDE.md](file:///workspace/RESOLVER_SERVER_GUIDE.md)

## Pham vi

Trong pham vi:

- them logic resolver cho `Videasy`
- them API route tra ve direct stream hoac fallback
- sua trang watch de uu tien stream noi bo
- giu fallback iframe
- them kiem tra co ban cho logic chon source neu hop ly

Ngoai pham vi:

- giai quyet tat ca provider khac ngay lap tuc
- viet bo decrypt generic cho moi mang stream
- loai bo toan bo server iframe cu

## Nguyen tac trien khai

- `Resolver first, iframe fallback`
- uu tien `m3u8`, sau do `mp4`
- khong xoa ngay server cu
- tach logic resolver ra `lib/` de de bao tri
- log loi ro rang nhung khong lam trang watch bi trang man hinh den

## Task Breakdown

### Task 1: Mo rong metadata phim

**Muc tieu**

Dam bao frontend hoac route resolver co du du lieu de resolve source.

**File chinh**

- `app/api/movie/[id]/route.js`
- `types/tmdb.ts`

**Can lam**

- mo rong request TMDB de lay them `external_ids`
- dam bao response co `imdb_id`
- kiem tra `release_date` / `first_air_date` da du de rut `year`
- neu can, cap nhat type cho du lieu moi

**Done khi**

- movie detail API tra ve duoc `imdb_id`
- frontend co the doc `title`, `year`, `imdb_id` on dinh

### Task 2: Tao helper tao khoa `b35ebba4`

**Muc tieu**

Tach logic tao ma khoa can thiet cho resolver thanh ham rieng.

**File de xuat**

- `lib/videasyResolver.ts`

**Can lam**

- viet ham tao chuoi hash tu `tmdbId`
- ham tra ve gia tri dung dinh dang ma resolver can
- comment ngan gon de giai thich input/output

**Done khi**

- co the goi mot ham nhu `buildVideasyKey(tmdbId)`
- ket qua phu hop voi PoC da xac minh

### Task 3: Tao ham lay `seed`

**Muc tieu**

Lay seed hop le tu API cua provider, co retry/toi uu cache nhe neu can.

**File de xuat**

- `lib/videasyResolver.ts`

**Can lam**

- fetch `https://api.speedracelight.com/seed?mediaId=<tmdbId>`
- parse `seed` va `ttlMs`
- neu hop ly, cache theo `tmdbId` trong thoi gian ngan
- xu ly retry 1 lan khi seed het han hoac 401

**Done khi**

- co the lay duoc `seed`
- loi seed khong lam crash route

### Task 4: Port ham giai ma payload `enc=2`

**Muc tieu**

Chuyen logic decrypt tu bundle provider sang code server-side cua du an.

**File de xuat**

- `lib/videasyResolver.ts`

**Can lam**

- port logic decode base64-url
- port logic tao byte mask va xor
- verify magic header
- tra ve JSON string da giai ma

**Luu y**

- uu tien viet code de doc duoc, khong copy minified code nguyen khoi neu tranh duoc
- neu buoc phai port sat nguon, can tach thanh cac helper nho

**Done khi**

- ham `decodeVideasyPayload(...)` tra ve JSON string hop le
- co the parse thanh object `{ sources, subtitles }`

### Task 5: Tao ham fetch sources tu resolver

**Muc tieu**

Tu metadata phim, lay ra danh sach source thuc te.

**File de xuat**

- `lib/videasyResolver.ts`

**Can lam**

- build params:
  - `title`
  - `mediaType`
  - `year`
  - `seasonId`
  - `episodeId`
  - `tmdbId`
  - `imdbId`
  - `enc=2`
  - `seed`
- goi endpoint `cdn/sources-with-title`
- giai ma ket qua
- parse thanh `sources`, `subtitles`

**Done khi**

- mot phim mau tra ve duoc danh sach source
- neu provider loi, ham tra ve loi co nghia

### Task 6: Chon source tot nhat

**Muc tieu**

Chon direct stream phu hop nhat cho player noi bo.

**File de xuat**

- `lib/videasyResolver.ts`

**Can lam**

- uu tien `.m3u8`
- neu khong co, thu `mp4`
- bo qua nguon khong phu hop neu chi la page trung gian
- uu tien chat luong cao nhat trong nhom hop le
- giu danh sach subtitle neu co

**De xuat output**

```ts
type ResolvedStream = {
  url: string;
  type: 'hls' | 'video';
  quality?: string;
  subtitles?: Array<{ label?: string; file?: string }>;
};
```

**Done khi**

- co ham `pickBestSource(sources)`
- output co the dua thang vao `SmartVideoPlayer`

### Task 7: Tao API route resolver moi

**Muc tieu**

Mo ra endpoint noi bo de frontend khong can biet logic decrypt.

**File de xuat**

- `app/api/resolve-stream/[type]/[id]/route.ts`

**Can lam**

- nhan `type`, `id`
- nhan `title`, `year`, `imdbId`
- voi TV: nhan `season`, `episode`
- goi `lib/videasyResolver.ts`
- neu thanh cong:
  - tra `ok: true`
  - tra `streamUrl`, `streamType`, `quality`, `subtitles`
  - tra them `fallbackEmbedUrl`
- neu that bai:
  - tra `ok: false`
  - tra `fallbackEmbedUrl`

**Done khi**

- frontend goi duoc route
- route khong de lo logic decrypt ra client

### Task 8: Sua flow watch page

**Muc tieu**

Cho trang watch uu tien direct stream thay vi embed iframe.

**File chinh**

- `app/movie/[id]/[slug]/page.tsx`

**Can lam**

- thay state `embedUrl` bang state nguon phat ro nghia hon
- khi bam play:
  - goi route resolver moi truoc
  - neu co stream thi set mode `stream`
  - neu khong thi set mode `iframe`
- hien thong bao loi hop ly neu ca resolver va iframe deu loi

**Done khi**

- co the phat bang `m3u8/mp4` khi resolver thanh cong
- van mo duoc iframe fallback khi can

### Task 9: Dieu chinh `SmartVideoPlayer` neu can

**Muc tieu**

Dam bao player hien tai an khop voi data moi.

**File chinh**

- `components/SmartVideoPlayer.tsx`

**Can lam**

- xac nhan detect `.m3u8` da hoat dong dung
- chi them props neu that su can cho subtitles/metadata
- tranh sua lon neu `SmartVideoPlayer` da du dung

**Done khi**

- player phat duoc direct stream tu route moi
- khong gay hoi quy cho iframe fallback

### Task 10: Them feature flag an toan

**Muc tieu**

Cho phep bat/tat resolver de rollback nhanh.

**File de xuat**

- `app/api/resolve-stream/[type]/[id]/route.ts`
- hoac `lib/videasyResolver.ts`

**Can lam**

- doc env, vi du `ENABLE_VIDEASY_RESOLVER=true`
- neu tat, bo qua resolver va chi tra fallback iframe

**Done khi**

- co the rollback khong can go bo code

### Task 11: Logging va quan sat

**Muc tieu**

De debug khi provider doi thuat toan hoac loi.

**Can lam**

- log ro cac nhom loi:
  - seed fail
  - decrypt fail
  - source empty
  - fallback iframe used
- tranh log ra qua nhieu thong tin nhay cam

**Done khi**

- de xac dinh duoc route hong o buoc nao

### Task 12: Test va verify

**Muc tieu**

Xac nhan huong moi hoat dong thuc te.

**Can lam**

- test it nhat 1 phim movie dang play duoc
- neu co TV route, test them 1 tap
- xac nhan:
  - khong mo tab moi khi xem bang direct stream
  - `SmartVideoPlayer` phat duoc
  - resolver loi thi fallback iframe

**Test co the them**

- unit test cho:
  - `buildVideasyKey`
  - `pickBestSource`
- khong can test snapshot ram ro cho player

**Done khi**

- qua test tay cho it nhat 2 case
- lint/test khong vo them loi moi do code vua sua

## Thu tu thuc hien khuyen nghi

1. Task 1
2. Task 2
3. Task 3
4. Task 4
5. Task 5
6. Task 6
7. Task 7
8. Task 8
9. Task 9
10. Task 10
11. Task 11
12. Task 12

## Moc ban giao

### Milestone A: Proof of Concept

- resolver tra ve duoc 1 link `m3u8`
- chua can tich hop UI day du

### Milestone B: Tich hop watch page

- bam `Start Watching` se uu tien direct stream
- fallback iframe hoat dong

### Milestone C: Hardening

- co feature flag
- co logging
- co test co ban

## Dinh nghia hoan thanh

Duoc xem la xong khi:

- trang watch uu tien phat direct stream
- khong con popunder/tab moi trong case direct stream
- van giu fallback iframe khi resolver hong
- khong pha vo luong xem phim hien tai
- code moi tach rieng, de bao tri

## Ghi chu de tranh sa lan

- Khong co gang "chan sach popup" neu van phat qua iframe cross-origin cua ben thu 3.
- Khong sua qua nhieu vao `SmartVideoPlayer` neu van dung duoc logic detect `hls/video/iframe`.
- Khong xoa provider iframe cu truoc khi direct resolver on dinh.
- Khong de frontend tu chua thuat toan decrypt; phan nay nen dat o server-side.

