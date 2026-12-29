# Nápady navíc

Věci mimo rozsah SPEC.md. Nedělat bez domluvy.

- Křídlo z více lichoběžníků na polovinu (lomené vzepětí, větroně). Řešič to umí, chybí jen v datech návrhu. Bude se hodit pro import z XFLR5 ve fázi 6.
- Směrovky na koncích křídla. V řešiči by se teď vychylovaly proti sobě.
- Graf součinitele vztlaku po rozpětí těsně před pádem spolu s mezí profilu. Bylo by vidět, kde a proč křídlo přetáhne nejdřív. Teď je u pádové rychlosti jen číslo.
- Kóty rozpětí a délky ve 3D pohledu a průhledné letadlo jako na modráku. Bylo to ve zkušebních vzhledech ve fázi 7.

## Let

- Proud vrtule přes ocas, její kroutivý moment a gyroskopický účinek.
- Zpoždění, se kterým úplav křídla dorazí k ocasu, a zdánlivá hmotnost vzduchu.
- Slabší kormidla při malých Reynoldsových číslech, v editoru i v letu najednou, aby se nerozešly.
- Výchylky a expo nastavitelné u návrhu. (Trim ne, viz notes.md.) Pomohlo by to i prvnímu startu: akrobata pilot naladěný na trenéra jinak neudrží.
- Vzlet a přistání na podvozku.
- Vzdálenost a směr zpátky k pilotovi. Na mapě bez konce se dá ztratit.
- Nárazy do stromů a domů.

## První start

- Kolik chyby letadlo snese: pro každý zdroj největší velikost, při které ještě devět z deseti startů vyjde.
- Pilot, který si výchylky zmenší podle toho, jak rychle letadlo klopí. Bez toho procenta u malých a obratných letadel nic neříkají.
- Přehrát si jeden vybraný hod jako let, třeba ten nejhorší.
- Porovnat dva vlastní návrhy mezi sebou, ne jen s trenérem.

## Výstupy

Grafy, model ploch a list návrhu jsou hotové ve fázi 8.

- Obrysy žeber do DXF nebo SVG pro laser nebo tisk na papír.
- Zkosená přední hrana kormidla, aby se mělo kam vychýlit, a otvory na nosník a závěsy. Teď jsou to plná tělesa a úpravy zbývají na CAD.
- Graf jako SVG, ne jen PNG.

## XFLR5 a Validation

- Import trupu z XFLR5, aspoň jako délka, šířka a výška.
- Otevřít letadlo ze stránky Validation rovnou v editoru.
- Vlastní adresa stránky (`#validation`), aby se na ni dalo odkázat z článku.
- Srovnání bočních derivací a kmitání, až bude projekt se stabilitní analýzou (T7).

## Tunel

- Větší tunel, 8 × 5 hloubek, na obrazovce jen jeho střed. Ve stallu by vztlak klesl z 1,6 na 1,3 (měření 0,6), ale tunel by byl třikrát pomalejší a zabral třikrát víc paměti.
- **Nejlepší cesta ke správným silám ve stallu:** nechat dnešní tunel a kolem něj přidat hrubou mřížku, aby stěny byly daleko. Vztlak ve 20° by klesl z 1,5 asi na 1,0 jako u ostatních 2D programů (měření 0,6 až 0,8). Okolí 10 × 8 hloubek s dvakrát většími buňkami by stálo asi 1,7× víc práce.
- Jemná mřížka jen kolem profilu a hrubá jinde. Buněk by bylo asi čtyřikrát míň, ale dlaždice by se musely po každém kroku zastavit na rozhraní, takže by zbylo zrychlení nejspíš dvakrát.

## Profily

- Míchání dvou profilů v poměru (v XFLR5 Interpolate foils).
- Graf křivosti povrchu, na kterém jsou vidět hrboly dřív než na tvaru.
- Přenos celého seznamu vlastních profilů do jiného prohlížeče jedním souborem.
- Import z XFLR5 vezme přesný tvar profilu ze souboru místo nejbližšího z tabulky.
- Turbulátor: přechod vynucený na zvoleném místě.
- Klapka na profilu a její vliv na odtržení.
- Obrácená úloha: zadat rozložení tlaku a dostat tvar.
- Tlačítko Smooth: vyhladí profil, na kterém se vzduch odtrhne, a ukáže rozdíl.
- Dovolit let i s profilem bez polár jako s věčně odtrženým (deska z modelu AERODAS).
