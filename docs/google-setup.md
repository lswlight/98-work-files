# 구글 클라우드 설정 (휴대폰으로 따라 하기)

구글 화면 이름은 2026년 12월에 구글 공식 안내로 확인했어요.
한국어 화면에서는 같은 메뉴가 조금 다른 말로 보일 수 있어요(괄호 안 영어 이름도 같이 봐 주세요).
휴대폰 크롬에서 메뉴(⋮) > "데스크톱 사이트"를 켜면 화면이 덜 잘려요.

1. **프로젝트 만들기**: console.cloud.google.com 열기 > 위쪽 프로젝트 이름 누르기 > 새 프로젝트(New project) > 이름 `web-office` > 만들기. 만든 프로젝트가 위쪽에 선택돼 있는지 확인.
2. **드라이브 API 켜기**: 메뉴 ☰ > API 및 서비스(APIs & Services) > 라이브러리(Library) > "Google Drive API" 검색 > 사용(Enable).
3. **구글 인증 플랫폼 시작**: 메뉴 ☰ > Google 인증 플랫폼(Google Auth Platform) > 시작하기(Get started).
   - 앱 정보: 앱 이름 `웹오피스`, 사용자 지원 이메일은 내 Gmail
   - 대상(Audience): 외부(External)
   - 연락처 정보: 내 Gmail
   - 약관 동의에 체크 > 만들기
4. **테스트 사용자에 나 넣기**: 왼쪽 대상(Audience) > 테스트 사용자(Test users) > 사용자 추가(Add users) > 내 Gmail > 저장. 게시 상태는 "테스트" 그대로 두기.
5. **드라이브 권한 넣기**: 왼쪽 데이터 액세스(Data Access) > 범위 추가 또는 삭제(Add or remove scopes) > 검색칸에 `drive.file` > `.../auth/drive.file` 체크 > 업데이트 > 저장.
6. **웹 클라이언트 ID 만들기**: 왼쪽 클라이언트(Clients) > 클라이언트 만들기(Create client) > 애플리케이션 유형 "웹 애플리케이션(Web application)" > 이름 `웹오피스 웹` > 승인된 JavaScript 원본(Authorized JavaScript origins) > URI 추가 > `https://lswlight.github.io` > 만들기.
   - 주소 뒤에 `/`나 `/web-office`를 붙이지 않아요(원본은 주소 앞부분만).
   - Cloudflare Pages로 올리면 `https://<프로젝트이름>.pages.dev`를 넣어요.
   - "승인된 리디렉션 URI"는 비워 둬요.
7. **클라이언트 ID 복사**: `...apps.googleusercontent.com`으로 끝나는 글자를 복사해서 보내 주세요. 같이 나오는 "클라이언트 보안 비밀번호(secret)"는 이 앱에 필요 없으니 보내지 마세요.

알아둘 점
- 설정이 반영되기까지 5분에서 몇 시간 걸릴 수 있어요.
- 처음 로그인할 때 "Google에서 확인하지 않은 앱" 경고가 나와요. 내가 만든 앱이라 계속을 누르면 돼요.
- 테스트 상태에서는 허용이 7일 뒤 끝나서, 일주일쯤마다 로그인을 한 번 더 하게 돼요.
