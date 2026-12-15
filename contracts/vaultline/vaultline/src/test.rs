#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String,
};
use yield_adapter::{VaultlineYieldAdapter, VaultlineYieldAdapterClient};

const USDC: i128 = 10_000_000; // 7 decimals
const DAY: u64 = 86_400;

struct Setup<'a> {
    env: Env,
    owner: Address,
    beneficiary: Address,
    token: TokenClient<'a>,
    adapter: VaultlineYieldAdapterClient<'a>,
    vl: VaultlineContractClient<'a>,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_700_000_000);

    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let beneficiary = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token_id = sac.address();
    let minter = StellarAssetClient::new(&env, &token_id);
    minter.mint(&owner, &(5_000 * USDC));
    minter.mint(&admin, &(1_000_000 * USDC));

    let adapter_id = env.register(VaultlineYieldAdapter, ());
    let adapter = VaultlineYieldAdapterClient::new(&env, &adapter_id);
    adapter.initialize(&admin, &token_id);

    let vl_id = env.register(VaultlineContract, ());
    let vl = VaultlineContractClient::new(&env, &vl_id);
    vl.initialize(&admin, &adapter_id);

    Setup {
        token: TokenClient::new(&env, &token_id),
        env,
        owner,
        beneficiary,
        adapter,
        vl,
    }
}

fn new_vault(s: &Setup) -> u64 {
    s.vl.create_vault(
        &s.owner,
        &s.beneficiary,
        &s.token.address,
        &String::from_str(&s.env, "Annual Apartment Rent"),
        &(1_200 * USDC),
        &(s.env.ledger().timestamp() + 90 * DAY),
    )
}

#[test]
fn creates_vault_and_reads_metadata() {
    let s = setup();
    let id = new_vault(&s);
    assert_eq!(id, 1);
    let v = s.vl.get_vault(&id);
    assert_eq!(v.owner, s.owner);
    assert_eq!(v.beneficiary, s.beneficiary);
    assert_eq!(v.name, String::from_str(&s.env, "Annual Apartment Rent"));
    assert_eq!(v.target_amount, 1_200 * USDC);
    assert_eq!(v.principal_deposited, 0);
    assert!(!v.is_settled);
    assert_eq!(s.vl.get_user_vaults(&s.owner).len(), 1);
    assert_eq!(new_vault(&s), 2);
    assert_eq!(s.vl.get_user_vaults(&s.owner).len(), 2);
}

#[test]
fn deposit_mints_shares() {
    let s = setup();
    let id = new_vault(&s);
    s.vl.deposit(&id, &(1_000 * USDC));
    let v = s.vl.get_vault(&id);
    assert_eq!(v.principal_deposited, 1_000 * USDC);
    assert_eq!(v.yield_shares, 1_000 * USDC);
    assert_eq!(v.current_value, 1_000 * USDC);
    assert_eq!(v.available_advance_cap, 300 * USDC);
    assert_eq!(s.adapter.shares_of(&s.vl.address), 1_000 * USDC);
    assert_eq!(s.token.balance(&s.adapter.address), 1_000 * USDC);
    assert_eq!(s.token.balance(&s.owner), 4_000 * USDC);
}

#[test]
fn draws_advance_within_cap() {
    let s = setup();
    let id = new_vault(&s);
    s.vl.deposit(&id, &(1_000 * USDC));
    s.vl.draw_advance(&id, &(250 * USDC));
    let v = s.vl.get_vault(&id);
    assert_eq!(v.advance_drawn, 250 * USDC);
    assert_eq!(v.current_value, 750 * USDC);
    assert_eq!(v.available_advance_cap, 50 * USDC);
    assert_eq!(v.net_repayment_due, 250 * USDC);
    assert_eq!(s.token.balance(&s.owner), 4_250 * USDC);
    // Exactly the cap is allowed.
    s.vl.draw_advance(&id, &(50 * USDC));
    assert_eq!(s.vl.get_vault(&id).available_advance_cap, 0);
}

#[test]
fn rejects_31_percent_draw() {
    let s = setup();
    let id = new_vault(&s);
    s.vl.deposit(&id, &(1_000 * USDC));
    let r = s.vl.try_draw_advance(&id, &(310 * USDC));
    assert_eq!(r, Err(Ok(soroban_sdk::Error::from_contract_error(Error::ExceedsEmergencyCap as u32))));
    // Cumulative draws are capped too.
    s.vl.draw_advance(&id, &(250 * USDC));
    let r = s.vl.try_draw_advance(&id, &(200 * USDC));
    assert_eq!(r, Err(Ok(soroban_sdk::Error::from_contract_error(Error::ExceedsEmergencyCap as u32))));
    let r = s.vl.try_draw_advance(&id, &0);
    assert_eq!(r, Err(Ok(soroban_sdk::Error::from_contract_error(Error::ExceedsEmergencyCap as u32))));
    assert_eq!(s.vl.get_vault(&id).advance_drawn, 250 * USDC);
}

#[test]
fn yield_offsets_repayment() {
    let s = setup();
    let id = new_vault(&s);
    s.vl.deposit(&id, &(1_000 * USDC));
    s.vl.draw_advance(&id, &(250 * USDC));
    s.vl.accrue_demo_yield(&id, &(15 * USDC));

    let v = s.vl.get_vault(&id);
    assert_eq!(v.accrued_yield, 15 * USDC);
    assert_eq!(v.net_repayment_due, 235 * USDC);

    let before = s.token.balance(&s.owner);
    s.vl.repay_advance(&id, &(1_000 * USDC));
    let paid = before - s.token.balance(&s.owner);
    assert_eq!(paid, 235 * USDC, "owner pays advance minus accrued yield");

    let v = s.vl.get_vault(&id);
    assert_eq!(v.advance_drawn, 0);
    assert_eq!(v.net_repayment_due, 0);
    // Vault is restored to full principal.
    assert!((v.current_value - 1_000 * USDC).abs() <= 1);
}

#[test]
fn partial_cash_repay_respects_max() {
    let s = setup();
    let id = new_vault(&s);
    s.vl.deposit(&id, &(1_000 * USDC));
    s.vl.draw_advance(&id, &(200 * USDC));
    s.vl.repay_advance(&id, &(50 * USDC));
    assert_eq!(s.vl.get_vault(&id).advance_drawn, 150 * USDC);
}

#[test]
fn early_unlock_is_rejected() {
    let s = setup();
    let id = new_vault(&s);
    s.vl.deposit(&id, &(1_000 * USDC));
    let r = s.vl.try_unlock_and_disburse(&id);
    assert_eq!(r, Err(Ok(soroban_sdk::Error::from_contract_error(Error::VaultStillLocked as u32))));
}

#[test]
fn disburses_to_beneficiary_at_maturity() {
    let s = setup();
    let id = new_vault(&s);
    s.vl.deposit(&id, &(1_000 * USDC));
    s.vl.draw_advance(&id, &(100 * USDC));
    s.vl.accrue_demo_yield(&id, &(18 * USDC));
    s.env.ledger().with_mut(|l| l.timestamp += 90 * DAY);

    let paid = s.vl.unlock_and_disburse(&id);
    // 1000 deposited - 100 unpaid advance + 18 yield
    assert!((paid - 918 * USDC).abs() <= 1);
    assert_eq!(s.token.balance(&s.beneficiary), paid);
    let v = s.vl.get_vault(&id);
    assert!(v.is_settled);
    assert_eq!(v.yield_shares, 0);
    assert_eq!(
        s.vl.try_unlock_and_disburse(&id),
        Err(Ok(soroban_sdk::Error::from_contract_error(Error::VaultSettled as u32)))
    );
    assert_eq!(s.vl.try_deposit(&id, &USDC), Err(Ok(soroban_sdk::Error::from_contract_error(Error::VaultSettled as u32))));
}

#[test]
fn yield_is_isolated_between_vaults() {
    let s = setup();
    let a = new_vault(&s);
    let b = new_vault(&s);
    s.vl.deposit(&a, &(1_000 * USDC));
    s.vl.deposit(&b, &(1_000 * USDC));
    s.vl.accrue_demo_yield(&a, &(20 * USDC));
    assert_eq!(s.vl.get_vault(&a).accrued_yield, 20 * USDC);
    assert_eq!(s.vl.get_vault(&b).accrued_yield, 0);
}

#[test]
fn rejects_past_unlock_and_double_init() {
    let s = setup();
    let r = s.vl.try_create_vault(
        &s.owner,
        &s.beneficiary,
        &s.token.address,
        &String::from_str(&s.env, "Tax"),
        &USDC,
        &(s.env.ledger().timestamp()),
    );
    assert_eq!(r, Err(Ok(soroban_sdk::Error::from_contract_error(Error::InvalidUnlockTime as u32))));
    let r = s.vl.try_initialize(&s.owner, &s.adapter.address);
    assert_eq!(r, Err(Ok(soroban_sdk::Error::from_contract_error(Error::AlreadyInitialized as u32))));
}
