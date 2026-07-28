# Resolver Server Guide

## Muc tieu

- Chan popup/tab moi do iframe player quang cao gay ra.
- Van giu kha nang phat phim.
- Khong phu thuoc vao `sandbox` cua iframe, vi cac provider hien tai phat hien sandbox va tu choi phat.
- Uu tien lay `m3u8`/direct stream roi phat bang player noi bo trong `SmartVideoPlayer`.

## Ket luan ky thuat da xac minh

- Cach "chan popup tren iframe cross-origin" chi la best effort, khong the dam bao sach 100%.
- Cac provider dang dung trong `lib/videoServers.ts` deu co dau hieu chong sandbox:
  - `Videasy`: phat hien `Iframe Sandbox Detected`
  - `2Embed`: phat hien `Sandbox Detected`
  - `SuperEmbed`: phat hien `Sandboxing is not allowed`
- Khi mo truc tiep `Videasy`, player cua no khong phat tu iframe nguon quang cao ngay lap tuc, ma tu goi API rieng de resolve ra danh sach source.
- Da xac minh duoc provider `Videasy` co the tra ve link `m3u8` truc tiep. Day la huong kha thi nhat de loai bo popup tan goc.

## Y tuong tong the

Thay vi tra ve `embedURL` cua ben thu 3 cho frontend, backend cua site se:

1. Nhan thong tin phim/tap.
2. Goi API resolver cua provider.
3. Giai ma payload source.
4. Chon source tot nhat (`m3u8` uu tien cao nhat).
5. Tra ve direct stream cho frontend.
6. Frontend phat bang `SmartVideoPlayer` theo che do `hls` hoac `video`.
7. Neu resolver that bai, moi fallback sang `iframe`.

## Luong trien khai de xuat

### 1. Tao server-side resolver moi

Tao route moi, vi du:

- `app/api/resolve-stream/[type]/[id]/route.ts`

Route nay se:

- Nhan `type`, `id`
- Nhan them metadata can thiet:
  - `title`
  - `year`
  - `imdbId`
  - voi TV:
    - `season`
    - `episode`
- Goi resolver cua provider
- Giai ma payload
- Tra JSON dang:

```json
{
  "ok": true,
  "streamUrl": "https://...m3u8",
  "streamType": "hls",
  "quality": "1080p",
  "subtitles": [],
  "provider": "videasy-resolver",
  "fallbackEmbedUrl": "https://player.videasy.net/movie/123"
}
```

Neu loi:

```json
{
  "ok": false,
  "error": "Resolver failed",
  "fallbackEmbedUrl": "https://player.videasy.net/movie/123"
}
```

### 2. Tach logic resolver vao `lib/`

Nen dat trong file rieng, vi du:

- `lib/videasyResolver.ts`

File nay nen chua:

- ham tao `b35ebba4`
- ham lay `seed`
- ham giai ma payload `enc=2`
- ham fetch sources
- ham chon source tot nhat

Khong nen nhet toan bo vao route API.

### 3. Su dung metadata phim day du

Route hien tai `app/api/movie/[id]/route.js` dang chua append `external_ids`, nen co the thieu `imdb_id`.

Can mo rong route nay de frontend lay du:

- `imdb_id`
- `release_date` hoac `first_air_date`
- neu can cho TV thi them thong tin season/episode sau

Neu resolver can title da noi dia hoa, co the bat dau bang:

- `movie.title || movie.name`
- `release_date?.slice(0, 4)` hoac `first_air_date?.slice(0, 4)`
- `imdb_id`

### 4. Sua flow trong trang watch

File lien quan:

- `app/movie/[id]/[slug]/page.tsx`

Hien tai trang nay:

- goi `/api/video-sources/...`
- lay `embedURL`
- dua vao `SmartVideoPlayer`

Can doi thanh:

1. Goi route resolver moi truoc
2. Neu co `streamUrl`:
   - set nguon phat truc tiep
   - `SmartVideoPlayer` se tu detect `hls` neu duoi `.m3u8`
3. Neu resolver fail:
   - fallback ve `embedURL`

Nen doi state tu:

- `embedUrl`

thanh 1 object ro rang hon, vi du:

```ts
type PlaybackSource = {
  url: string;
  mode: 'stream' | 'iframe';
  provider: string;
};
```

### 5. Uu tien direct stream, fallback iframe

Thu tu an toan:

1. `m3u8`
2. `mp4`
3. `iframe`

Ly do:

- `m3u8/mp4` khong tao popup do ben thu 3 dieu huong qua iframe
- UX tot hon
- de kiem soat player hon

### 6. Giu fallback de tranh gay mat phim

Khong nen xoa iframe fallback ngay.

Ly do:

- Resolver co the hong bat ky luc nao
- Seed co TTL ngan
- Provider co the doi thuat toan giai ma

Ban dau nen de che do:

- `Resolver first`
- `Iframe fallback`

## Nhung diem da tim duoc tu provider

Tu qua trinh phan tich `Videasy`:

- API seed:
  - `https://api.speedracelight.com/seed?mediaId=<tmdbId>`
- API source:
  - `https://api.speedracelight.com/cdn/sources-with-title?...&enc=2&seed=...`
- Payload tra ve la chuoi da ma hoa, khong phai JSON thuong.
- Trong bundle cua player co ham giai ma client-side.
- Da xac minh co luc tra ve source nhu:

```text
https://moon.ironwallnet.net/.../index-s1080p-v1-a1.m3u8
```

Dieu nay chung minh huong resolver la kha thi.

## Cach chia phase lam viec

### Phase 1: PoC

- Viet `lib/videasyResolver.ts`
- Hardcode test voi 1 phim
- Xac minh route tra ve `m3u8`

### Phase 2: Tich hop

- Tao route `resolve-stream`
- Sua `page.tsx` de uu tien stream
- Fallback ve iframe cu

### Phase 3: Lam chac

- Timeout ngan cho resolver
- Log loi ro rang
- Retry 1 lan neu seed het han
- Chon source theo uu tien chat luong va type

### Phase 4: Bao tri

- Co feature flag bat/tat resolver
- Co fallback provider khac neu `Videasy` hong
- Co test cho ham build payload va chon source

## Rui ro can chap nhan

- Provider co the doi thuat toan giai ma bat ky luc nao.
- Direct stream co the can header dac biet trong mot so truong hop.
- Mot so link `m3u8` co the chet nhanh hoac rang buoc theo thoi gian.
- Neu provider doi endpoint, resolver se hong truoc khi iframe hong.

## De xuat sua file nao truoc

Thu tu hop ly:

1. `app/api/movie/[id]/route.js`
2. `lib/videasyResolver.ts`
3. `app/api/resolve-stream/[type]/[id]/route.ts`
4. `app/movie/[id]/[slug]/page.tsx`
5. `components/SmartVideoPlayer.tsx` chi neu can them metadata/phu de

## Tieu chi hoan thanh

- Cham vao player khong mo tab moi do provider iframe.
- Phim van phat duoc bang direct stream trong da so case.
- Khi resolver loi, he thong tu fallback ve iframe cu.
- Khong lam hong cac server hien co.

## Ghi chu quan trong

- Neu muc tieu la "chan popup 100% va van giu iframe ben thu 3 nguyen ban", day khong phai huong on dinh tren web do same-origin policy.
- Neu muc tieu la "chan popup 100% thuc te cho nguoi dung", huong dung la:
  - bo iframe quang cao
  - lay direct stream
  - phat bang player cua chinh site

